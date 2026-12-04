import Foundation
import Observation
import SwiftUI
import UniformTypeIdentifiers
import WebKit

struct Lane: Codable, Identifiable, Equatable {
  let id: String
  let title: String
  let connected: Bool
  var activity: LaneActivity?
}

enum LaneActivity: String, Codable {
  case idle, queued, working, waiting

  var clip: AvatarClip {
    switch self {
    case .idle: .idle
    case .queued: .walking
    case .working: .running
    case .waiting: .wave
    }
  }
}

enum AvatarClip: String, Codable, CaseIterable {
  case idle = "Idle"
  case wave = "Wave"
  case walking = "Walking"
  case running = "Running"

  static func named(_ name: String) -> Self? {
    switch name.lowercased().replacingOccurrences(of: "_", with: " ") {
    case "idle", "idle 4", "breathing idle": .idle
    case "wave", "waving": .wave
    case "walk", "walking": .walking
    case "run", "running": .running
    default: nil
    }
  }
}

struct Avatar: Codable, Equatable, Sendable {
  enum Size: String, Codable, CaseIterable {
    case tabletop, room
  }

  enum Style: String, Codable, CaseIterable {
    case cobalt, amber, jade, bot, model
  }

  var style: Style = .cobalt
  var size: Size = .tabletop
  var modelURL = ""
  var localModel: String?
  var localClips: [AvatarClip: String]?
  var libraryName: String?

  var localFiles: [String] {
    (localModel.map { [$0] } ?? []) + (localClips.map { Array($0.values) } ?? [])
  }

  mutating func remapFiles(_ names: [String: String]) {
    localModel = localModel.flatMap { names[$0] }
    localClips = localClips?.compactMapValues { names[$0] }
  }

  func hasSameModel(as other: Self) -> Bool {
    style == other.style && localModel == other.localModel && modelURL == other.modelURL
      && localClips == other.localClips
  }
}

struct OfficeProfile: Codable {
  var avatars: [String: Avatar] = [:]
}

struct OfficeProfileDocument: Codable, FileDocument {
  static var readableContentTypes: [UTType] { [.json] }
  var profile: OfficeProfile
  var models: [String: Data]

  init(profile: OfficeProfile, models: [String: Data]) {
    self.profile = profile
    self.models = models
  }

  init(configuration: ReadConfiguration) throws {
    guard let bytes = configuration.file.regularFileContents else {
      throw CocoaError(.fileReadCorruptFile)
    }
    self = try JSONDecoder().decode(Self.self, from: bytes)
  }

  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
    FileWrapper(regularFileWithContents: try JSONEncoder().encode(self))
  }
}

@Observable @MainActor
final class Office {
  var serverAddress = UserDefaults.standard.string(forKey: "office.server") ?? ""
  var selectedLane: Lane.ID?
  var browserWindow: UUID?
  @ObservationIgnored private var client: BundledClient?
  private(set) var clientReady = false
  private(set) var lanes: [Lane] = []
  private(set) var placed: [Lane.ID] = []
  #if os(visionOS)
    struct RoomPlacement: Equatable {
      enum Action { case nearby, floor, surface }
      let lane: Lane.ID
      let action: Action
      private let request = UUID()
    }

    private(set) var openingRoom = false
    private(set) var roomPlacement: RoomPlacement?
  #endif
  private(set) var awaiting: Set<Lane.ID> = []
  private(set) var replies: [Lane.ID: String] = [:]
  var notice: String?
  var looksToTalk = UserDefaults.standard.object(forKey: "office.looksToTalk") as? Bool ?? true {
    didSet { UserDefaults.standard.set(looksToTalk, forKey: "office.looksToTalk") }
  }
  var speaksReplies = true

  @ObservationIgnored private let profileSync = AvatarProfileSync()
  @ObservationIgnored private var profileSyncTask: Task<Void, Never>?
  @ObservationIgnored private var profileEntries: AvatarProfileSync.Entries
  @ObservationIgnored private let syncDevice: UUID
  @ObservationIgnored private var applyingSync = false
  private(set) var syncFolderName: String?
  @ObservationIgnored private var syncFolderURL: URL?
  @ObservationIgnored private let avatarLibrary = AvatarLibrary()
  @ObservationIgnored private var avatarFolderURL: URL?
  private(set) var avatarFolderName: String?
  private(set) var avatarSources: [AvatarSource] = []
  private(set) var importingAvatar = false
  #if os(macOS)
    @ObservationIgnored private var agentAvatarTask: Task<Void, Never>?
  #endif
  private(set) var syncStatus = "Off"
  private(set) var avatarDownloads: [String: AvatarDownload] = [:]
  private(set) var lastSyncCheck: Date?

  var profile: OfficeProfile {
    didSet {
      guard !applyingSync else { return }
      let revision = AvatarProfileRevision(date: .now, author: syncDevice.uuidString)
      for lane in Set(oldValue.avatars.keys).union(profile.avatars.keys)
      where oldValue.avatars[lane] != profile.avatars[lane] {
        profileEntries[lane] = AvatarProfileEntry(avatar: profile.avatars[lane], revision: revision)
      }
      saveProfileEntries()
    }
  }

  @ObservationIgnored private lazy var handler = OfficeWebHandler(office: self)
  @ObservationIgnored private(set) lazy var browser: WKWebView = {
    let configuration = WKWebViewConfiguration()
    configuration.userContentController.add(handler, name: "spatialOffice")
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.navigationDelegate = handler
    view.uiDelegate = handler
    return view
  }()

  init() {
    let defaults = UserDefaults.standard
    let device =
      defaults.string(forKey: "office.avatarSync.device")
      .flatMap(UUID.init(uuidString:)) ?? UUID()
    defaults.set(device.uuidString, forKey: "office.avatarSync.device")
    syncDevice = device
    if let data = defaults.data(forKey: "office.avatarSync.entries"),
      let entries = try? JSONDecoder().decode(AvatarProfileSync.Entries.self, from: data)
    {
      profileEntries = entries
      profile = OfficeProfile(avatars: entries.compactMapValues(\.avatar))
    } else {
      let legacy =
        defaults.data(forKey: "office.profile")
        .flatMap { try? JSONDecoder().decode(OfficeProfile.self, from: $0) } ?? OfficeProfile()
      #if os(macOS)
        let source = "mac-" + device.uuidString
      #else
        let source = "headset-" + device.uuidString
      #endif
      let revision = AvatarProfileRevision(date: .distantPast, author: source)
      profileEntries = legacy.avatars.mapValues {
        AvatarProfileEntry(avatar: $0, revision: revision)
      }
      profile = legacy
    }
    if let bookmark = defaults.data(forKey: "office.avatarLibrary.folder") {
      avatarFolderURL = try? AvatarProfileSync.resolve(bookmark)
      avatarFolderName = avatarFolderURL?.lastPathComponent
    }
  }

  var selected: Lane? { lanes.first { $0.id == selectedLane } }

  func startClient() {
    startProfileSync()
    #if os(macOS)
      if agentAvatarTask == nil { watchAgentAvatars() }
    #endif
    guard client == nil else { return }
    guard let assets = Bundle.main.url(forResource: "WebClient", withExtension: nil) else {
      notice = "This build is missing its bundled T3 client."
      return
    }
    do {
      let client = try BundledClient(assets: assets)
      self.client = client
      client.start { [weak self] state in
        Task { @MainActor [weak self] in
          guard let self else { return }
          switch state {
          case .ready:
            clientReady = true
            browser.load(URLRequest(url: BundledClient.origin))
          case .failed(let error):
            clientReady = false
            notice = "Could not open the T3 client: \(error.localizedDescription)"
          default: break
          }
        }
      }
    } catch {
      notice = "Could not open the T3 client: \(error.localizedDescription)"
    }
  }

  func chooseSyncFolder(_ folder: URL) throws {
    let bookmark = try AvatarProfileSync.bookmark(for: folder)
    UserDefaults.standard.set(bookmark, forKey: "office.avatarSync.folder")
    profileSyncTask?.cancel()
    profileSyncTask = nil
    syncFolderName = folder.lastPathComponent
    startProfileSync()
  }

  func stopProfileSync() {
    UserDefaults.standard.removeObject(forKey: "office.avatarSync.folder")
    profileSyncTask?.cancel()
    profileSyncTask = nil
    syncFolderName = nil
    syncFolderURL = nil
    syncStatus = "Off"
    avatarDownloads = [:]
    lastSyncCheck = nil
    #if os(macOS)
      watchAgentAvatars()
    #endif
  }

  private func startProfileSync() {
    guard profileSyncTask == nil,
      let bookmark = UserDefaults.standard.data(forKey: "office.avatarSync.folder")
    else { return }
    let folder: URL
    do {
      folder = try AvatarProfileSync.resolve(bookmark)
    } catch {
      syncStatus = "Choose the sync folder again."
      return
    }
    syncFolderName = folder.lastPathComponent
    syncFolderURL = folder
    #if os(macOS)
      watchAgentAvatars()
    #endif
    syncStatus = "Checking for changes…"
    avatarDownloads = [:]
    lastSyncCheck = nil
    profileSyncTask = Task { [weak self] in
      while !Task.isCancelled {
        await self?.syncProfiles(in: folder)
        try? await Task.sleep(for: .seconds(4))
      }
    }
  }

  private func syncProfiles(in folder: URL) async {
    do {
      let result = try await profileSync.update(
        folder: folder, device: syncDevice, localModels: modelsFolder(), entries: profileEntries)
      guard !Task.isCancelled else { return }
      var changed = false
      for (lane, entry) in result.entries
      where profileEntries[lane].map({ $0.revision < entry.revision }) ?? true {
        profileEntries[lane] = entry
        changed = true
      }
      if changed {
        applyingSync = true
        profile = OfficeProfile(avatars: profileEntries.compactMapValues(\.avatar))
        applyingSync = false
        saveProfileEntries()
      }
      avatarDownloads = result.downloads
      lastSyncCheck = .now
      if result.waitingForFiles {
        syncStatus = "Waiting for iCloud files"
      } else {
        syncStatus = result.hasPeer ? "Up to date with shared folder" : "Waiting for another device"
      }
    } catch {
      if !Task.isCancelled {
        syncStatus = "Sync paused. \(error.localizedDescription)"
      }
    }
  }

  private func saveProfileEntries() {
    if let data = try? JSONEncoder().encode(profileEntries) {
      UserDefaults.standard.set(data, forKey: "office.avatarSync.entries")
    }
  }

  @discardableResult
  func connect(code: String) -> Bool {
    guard clientReady else { return false }
    guard let pairing = PairingAddress(input: serverAddress, code: code),
      let url = pairing.localURL(origin: BundledClient.origin)
    else {
      notice = "Enter a server address and pairing code, or paste a pairing link."
      return false
    }
    serverAddress = pairing.address.absoluteString
    UserDefaults.standard.set(serverAddress, forKey: "office.server")
    browser.load(URLRequest(url: url))
    return true
  }

  subscript(avatar lane: Lane.ID) -> Avatar {
    get { profile.avatars[lane] ?? Avatar() }
    set { profile.avatars[lane] = newValue }
  }

  func avatar(for lane: Lane.ID) -> Avatar { self[avatar: lane] }

  struct SavedAvatar: Identifiable {
    let id: String
    let name: String
    let avatar: Avatar
  }

  var savedAvatars: [SavedAvatar] {
    var seen: Set<[String]> = []
    return profile.avatars.sorted { $0.key < $1.key }.compactMap { entry in
      let avatar = entry.value
      guard let model = avatar.localModel,
        seen.insert([model] + avatar.localFiles.sorted()).inserted
      else { return nil }
      let name =
        avatar.libraryName ?? lanes.first(where: { $0.id == entry.key })?.title
        ?? "Custom model"
      return SavedAvatar(id: entry.key, name: name, avatar: avatar)
    }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  func useSavedAvatar(_ saved: SavedAvatar, for lane: Lane.ID) {
    var avatar = saved.avatar
    avatar.style = .model
    avatar.size = self[avatar: lane].size
    self[avatar: lane] = avatar
    selectedLane = lane
  }

  var hasBotAvatar: Bool { Self.botClipURL(.idle) != nil }

  static func botClipURL(_ clip: AvatarClip) -> URL? {
    Bundle.main.url(
      forResource: "ChonkyRobot_" + clip.rawValue, withExtension: "usdz",
      subdirectory: "WebClient/BotAvatar")
  }

  private var libraryFolder: URL? { avatarFolderURL ?? syncFolderURL }

  var hasAvatarFolder: Bool { avatarFolderName != nil || syncFolderName != nil }

  func chooseAvatarFolder(_ folder: URL) throws {
    let bookmark = try AvatarProfileSync.bookmark(for: folder)
    let url = try AvatarProfileSync.resolve(bookmark)
    UserDefaults.standard.set(bookmark, forKey: "office.avatarLibrary.folder")
    avatarFolderURL = url
    avatarFolderName = url.lastPathComponent
    avatarSources = []
    #if os(macOS)
      watchAgentAvatars()
    #endif
  }

  func refreshAvatarLibrary() async {
    let folder = libraryFolder
    let sources = await avatarLibrary.sources(in: folder)
    if !Task.isCancelled, folder == libraryFolder { avatarSources = sources }
  }

  func useAvatar(_ source: AvatarSource, for lane: Lane.ID, selectLane: Bool = true) async {
    guard !importingAvatar else { return }
    importingAvatar = true
    defer { importingAvatar = false }
    let revision = profileEntries[lane]?.revision
    do {
      let destination = try modelsFolder()
      let names = try await avatarLibrary.importFiles(
        for: source, in: libraryFolder, to: destination)
      guard !Task.isCancelled, profileEntries[lane]?.revision == revision else {
        for name in names.values {
          try? FileManager.default.removeItem(at: destination.appending(path: name))
        }
        return
      }
      setImportedAvatar(source, files: names, lane: lane)
      if selectLane { selectedLane = lane }
      notice = nil
    } catch {
      if !Task.isCancelled { notice = "Couldn’t use \(source.name): \(error.localizedDescription)" }
    }
  }

  private func setImportedAvatar(_ source: AvatarSource, files: [URL: String], lane: Lane.ID) {
    var avatar = self[avatar: lane]
    avatar.style = .model
    avatar.localModel = files[source.base]
    avatar.localClips = source.clips.compactMapValues { files[$0] }
    avatar.modelURL = ""
    avatar.libraryName = source.name
    self[avatar: lane] = avatar
  }

  #if os(macOS)
    private func watchAgentAvatars() {
      agentAvatarTask?.cancel()
      guard let folder = libraryFolder else {
        agentAvatarTask = nil
        return
      }
      agentAvatarTask = Task { [weak self] in
        while !Task.isCancelled {
          await self?.applyAgentAvatars(in: folder)
          try? await Task.sleep(for: .seconds(4))
        }
      }
    }

    func agentAvatarFolder(for lane: Lane.ID) throws -> URL {
      guard let folder = libraryFolder else { throw AvatarProfileSync.SyncError.folderMoved }
      let scoped = folder.startAccessingSecurityScopedResource()
      defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
      let agentFolder = AvatarLibrary.agentFolder(in: folder, lane: lane)
      try FileManager.default.createDirectory(at: agentFolder, withIntermediateDirectories: true)
      return agentFolder
    }

    private func applyAgentAvatars(in folder: URL) async {
      let scoped = folder.startAccessingSecurityScopedResource()
      defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
      let candidates = await avatarLibrary.agentSources(in: folder, lanes: lanes.map(\.id))
      guard !candidates.isEmpty else { return }
      let key = "office.avatarSync.agentModels"
      var applied = UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:]
      for (lane, source) in candidates {
        guard !Task.isCancelled else { return }
        do {
          let stamp = try source.stamp()
          guard applied[lane] != stamp else { continue }
          let revision = profileEntries[lane]?.revision
          let destination = try modelsFolder()
          let names = try await avatarLibrary.importFiles(
            for: source, in: folder, to: destination, matching: stamp)
          if Task.isCancelled || revision != profileEntries[lane]?.revision {
            for name in names.values {
              try? FileManager.default.removeItem(at: destination.appending(path: name))
            }
            if Task.isCancelled { return }
          } else {
            setImportedAvatar(source, files: names, lane: lane)
          }
          applied[lane] = stamp
          UserDefaults.standard.set(applied, forKey: key)
        } catch {
          if !(error is CancellationError), !Task.isCancelled {
            notice = "An agent avatar couldn’t be imported: \(error.localizedDescription)"
          }
        }
      }
    }

  #endif

  func importModel(from url: URL, for lane: Lane.ID) throws {
    let accessible = url.startAccessingSecurityScopedResource()
    defer { if accessible { url.stopAccessingSecurityScopedResource() } }
    let folder = try modelsFolder()
    var copied: [URL] = []
    do {
      let name = try Self.copyModel(url, to: folder, recording: &copied)
      let siblings = try? FileManager.default.contentsOfDirectory(
        at: url.deletingLastPathComponent(), includingPropertiesForKeys: nil)
      let stem = url.deletingPathExtension().lastPathComponent
      var clips: [AvatarClip: String] = [:]
      for sibling in (siblings ?? []).sorted(by: { $0.lastPathComponent < $1.lastPathComponent })
      where sibling != url && sibling.pathExtension.lowercased() == "usdz" {
        let other = sibling.deletingPathExtension().lastPathComponent
        let shared = String(zip(stem, other).prefix { $0 == $1 }.map(\.0))
        guard let cut = shared.lastIndex(of: "_"),
          stem.count > shared.distance(from: shared.startIndex, to: cut) + 1,
          let clip = AvatarClip.named(
            String(other.dropFirst(shared.distance(from: shared.startIndex, to: cut) + 1))),
          clips[clip] == nil, FileManager.default.isReadableFile(atPath: sibling.path)
        else { continue }
        clips[clip] = try Self.copyModel(sibling, to: folder, recording: &copied)
      }
      var avatar = self[avatar: lane]
      avatar.style = .model
      avatar.localModel = name
      avatar.localClips = clips
      avatar.modelURL = ""
      avatar.libraryName = nil
      self[avatar: lane] = avatar
    } catch {
      for file in copied { try? FileManager.default.removeItem(at: file) }
      throw error
    }
  }

  func importClip(_ clip: AvatarClip, from url: URL, for lane: Lane.ID) throws {
    let accessible = url.startAccessingSecurityScopedResource()
    defer { if accessible { url.stopAccessingSecurityScopedResource() } }
    let folder = try modelsFolder()
    var copied: [URL] = []
    let name = try Self.copyModel(url, to: folder, recording: &copied)
    var avatar = self[avatar: lane]
    var clips = avatar.localClips ?? [:]
    clips[clip] = name
    avatar.localClips = clips
    self[avatar: lane] = avatar
  }

  nonisolated static func copyModel(_ url: URL, to folder: URL, recording copied: inout [URL])
    throws -> String
  {
    guard url.pathExtension.lowercased() == "usdz" else {
      throw CocoaError(.fileReadUnsupportedScheme)
    }
    let name = UUID().uuidString + ".usdz"
    let output = folder.appending(path: name)
    try FileManager.default.copyItem(at: url, to: output)
    copied.append(output)
    return name
  }

  func loadProfile(from url: URL) throws {
    let accessible = url.startAccessingSecurityScopedResource()
    defer { if accessible { url.stopAccessingSecurityScopedResource() } }
    let document = try JSONDecoder().decode(OfficeProfileDocument.self, from: Data(contentsOf: url))
    let folder = try modelsFolder()
    let names = Set(document.profile.avatars.values.flatMap(\.localFiles))
    var remapped: [String: String] = [:]
    do {
      for original in names {
        guard let bytes = document.models[original], !bytes.isEmpty else {
          throw CocoaError(.fileReadCorruptFile)
        }
        let name = UUID().uuidString + ".usdz"
        try bytes.write(to: folder.appending(path: name), options: .atomic)
        remapped[original] = name
      }
    } catch {
      for name in remapped.values {
        try? FileManager.default.removeItem(at: folder.appending(path: name))
      }
      throw error
    }
    profile.avatars = document.profile.avatars.mapValues { avatar in
      var updated = avatar
      updated.remapFiles(remapped)
      return updated
    }
  }

  func exportProfile() throws -> OfficeProfileDocument {
    let names = Set(profile.avatars.values.flatMap(\.localFiles))
    let models = try Dictionary(
      uniqueKeysWithValues: names.map { name in
        (name, try Data(contentsOf: modelFile(named: name), options: .mappedIfSafe))
      })
    return OfficeProfileDocument(profile: profile, models: models)
  }

  func modelFile(named name: String) throws -> URL {
    guard AvatarProfileSync.isModelName(name) else {
      throw CocoaError(.fileReadInvalidFileName)
    }
    return try modelsFolder().appending(path: name)
  }

  func modelsFolder() throws -> URL {
    let folder = URL.applicationSupportDirectory.appending(path: "Spatial Office/Models")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder
  }

  #if os(visionOS)
    var toolbarLane: Lane? {
      guard let url = browser.url, accepts(url),
        let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath
      else { return selected }
      let parts = path.split(separator: "/")
      guard parts.count == 2, let environment = parts[0].removingPercentEncoding,
        let thread = parts[1].removingPercentEncoding
      else { return selected }
      return lanes.first { $0.id == "\(environment):\(thread)" } ?? selected
    }

    func placeInRoom(_ lane: Lane, open: () async -> Bool) async {
      guard !openingRoom, lanes.contains(where: { $0.id == lane.id }) else { return }
      if placed.contains(lane.id) {
        requestRoomPlacement(.nearby, lane: lane.id)
        return
      }
      let needsRoom = placed.isEmpty
      placed.append(lane.id)
      guard needsRoom else { return }
      openingRoom = true
      defer { openingRoom = false }
      if await open() { return }
      removeFromRoom(lane.id)
      notice = "The immersive space could not open."
    }

    func requestRoomPlacement(_ action: RoomPlacement.Action, lane: Lane.ID) {
      roomPlacement = RoomPlacement(lane: lane, action: action)
    }

    func removeFromRoom(_ lane: Lane.ID) {
      placed.removeAll { $0 == lane }
    }

    func clearRoom() {
      placed.removeAll()
      roomPlacement = nil
    }

    func repairLegacyAvatar(_ avatar: Avatar, for lane: Lane.ID) async {
      guard avatar.style == .model, let name = avatar.libraryName, let base = avatar.localModel,
        base == avatar.localClips?[.idle]
      else { return }
      if avatarSources.isEmpty { await refreshAvatarLibrary() }
      guard !Task.isCancelled, self[avatar: lane] == avatar,
        let source = avatarSources.first(where: {
          $0.name == name && $0.clips[.idle] != nil && $0.base != $0.clips[.idle]
        })
      else { return }
      await useAvatar(source, for: lane, selectLane: false)
    }
  #endif

  func send(_ text: String, to lane: Lane.ID) async {
    guard placed.contains(lane), lanes.contains(where: { $0.id == lane && $0.connected }),
      !awaiting.contains(lane), accepts(browser.url)
    else {
      notice = "That lane is no longer ready for dictation."
      return
    }
    awaiting.insert(lane)
    replies[lane] = nil
    if !(await command("send", lane: lane, text: text)) { awaiting.remove(lane) }
  }

  @discardableResult
  func command(_ action: String, lane: Lane.ID, text: String = "") async -> Bool {
    guard accepts(browser.url) else { return false }
    do {
      let delivered = try await browser.callAsyncJavaScript(
        """
        if (window.location.origin !== new URL(origin).origin) return false;
        return !window.dispatchEvent(new CustomEvent('spatial-office-command', {
          cancelable: true, detail: {action, lane, text}
        }));
        """,
        arguments: [
          "origin": BundledClient.origin.absoluteString, "action": action, "lane": lane,
          "text": text,
        ],
        in: nil,
        contentWorld: .page
      )
      if delivered as? Bool == true { return true }
    } catch {
      notice = error.localizedDescription
      return false
    }
    notice = "The T3 client is unavailable."
    return false
  }

  func accepts(_ url: URL?) -> Bool {
    url?.scheme == BundledClient.origin.scheme
      && url?.host == BundledClient.origin.host && url?.port == BundledClient.origin.port
  }

  func browserNavigated() {
    lanes = []
    awaiting = []
    notice = nil
  }

  func receive(_ payload: [String: Any]) {
    switch payload["type"] as? String {
    case "lanes":
      guard let json = payload["lanesJSON"] as? String,
        let snapshot = try? JSONDecoder().decode([Lane].self, from: Data(json.utf8))
      else { return }
      lanes = snapshot
      let live = Set(snapshot.map(\.id))
      placed.removeAll { !live.contains($0) }
      awaiting.formIntersection(live)
      replies = replies.filter { live.contains($0.key) }
      if selectedLane.map(live.contains) != true { selectedLane = snapshot.first?.id }
      if !snapshot.isEmpty { notice = nil }
    case "reply":
      guard let lane = payload["lane"] as? String, awaiting.remove(lane) != nil,
        let text = payload["text"] as? String
      else { return }
      replies[lane] = text
    case "failure":
      if let lane = payload["lane"] as? String { awaiting.remove(lane) }
      switch payload["code"] as? String {
      case "laneUnavailable": notice = "That lane is unavailable."
      case "noReply": notice = "This turn did not return a spoken reply."
      default:
        notice = "T3 could not confirm the message. Check the conversation before sending again."
      }
    default: break
    }
  }
}

@MainActor
private final class OfficeWebHandler: NSObject, WKScriptMessageHandler, WKNavigationDelegate,
  WKUIDelegate
{
  weak var office: Office?

  init(office: Office) { self.office = office }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, office?.accepts(message.frameInfo.request.url) == true,
      let payload = message.body as? [String: Any]
    else { return }
    office?.receive(payload)
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    office?.browserNavigated()
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    office?.notice = error.localizedDescription
  }

  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if action.targetFrame == nil, office?.accepts(action.request.url) == true {
      webView.load(action.request)
    }
    return nil
  }
}

#if os(macOS)
  struct OfficeBrowser: NSViewRepresentable {
    let view: WKWebView
    func makeNSView(context: Context) -> WKWebView { view }
    func updateNSView(_ webView: WKWebView, context: Context) {}
  }
#else
  struct OfficeBrowser: UIViewRepresentable {
    let view: WKWebView
    func makeUIView(context: Context) -> WKWebView { view }
    func updateUIView(_ webView: WKWebView, context: Context) {}
  }
#endif
