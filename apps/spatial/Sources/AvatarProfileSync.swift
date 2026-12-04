import Foundation

struct AvatarProfileRevision: Codable, Equatable, Comparable {
  let date: Date
  let author: String

  static func < (lhs: Self, rhs: Self) -> Bool {
    lhs.date == rhs.date ? lhs.author < rhs.author : lhs.date < rhs.date
  }
}

struct AvatarProfileEntry: Codable, Equatable {
  let avatar: Avatar?
  let revision: AvatarProfileRevision
}

struct AvatarDownload: Equatable {
  let name: String
  let ready: Int
  let total: Int
}

actor AvatarProfileSync {
  static let directoryName = "Spatial Office Sync"

  typealias Entries = [String: AvatarProfileEntry]

  struct Update {
    var entries: Entries
    var waitingForFiles: Bool
    var hasPeer: Bool
    var downloads: [String: AvatarDownload]
  }

  private let files = FileManager.default

  static func bookmark(for folder: URL) throws -> Data {
    let scoped = folder.startAccessingSecurityScopedResource()
    defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
    #if os(macOS)
      if let bookmark = try? folder.bookmarkData(options: .withSecurityScope) { return bookmark }
      return try folder.bookmarkData(options: .minimalBookmark)
    #else
      return try folder.bookmarkData(options: .minimalBookmark)
    #endif
  }

  static func resolve(_ bookmark: Data) throws -> URL {
    var stale = false
    #if os(macOS)
      let scoped = try? URL(
        resolvingBookmarkData: bookmark, options: [.withSecurityScope, .withoutUI],
        bookmarkDataIsStale: &stale)
      let folder =
        try scoped
        ?? URL(
          resolvingBookmarkData: bookmark, options: .withoutUI, bookmarkDataIsStale: &stale)
    #else
      let folder = try URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &stale)
    #endif
    guard !stale else { throw SyncError.folderMoved }
    return folder
  }

  func update(folder: URL, device: UUID, localModels: URL, entries: Entries) throws -> Update {
    let scoped = folder.startAccessingSecurityScopedResource()
    defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
    guard try folder.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else {
      throw SyncError.folderMoved
    }
    let root = folder.appending(path: Self.directoryName, directoryHint: .isDirectory)
    let profiles = root.appending(path: "Profiles", directoryHint: .isDirectory)
    let models = root.appending(path: "Models", directoryHint: .isDirectory)
    try files.createDirectory(at: profiles, withIntermediateDirectories: true)
    try files.createDirectory(at: models, withIntermediateDirectories: true)

    let ownURL = profiles.appending(path: device.uuidString + ".json")
    var newest = entries
    var published: Entries = [:]
    var waiting = false
    var canPublish = true
    var hasPeer = false
    var hasOwnSnapshot = false
    let snapshots = try files.contentsOfDirectory(at: profiles, includingPropertiesForKeys: nil)
    for url in snapshots where Self.isDeviceSnapshot(url) {
      try Task.checkCancellation()
      let isOwn = url.lastPathComponent == ownURL.lastPathComponent
      if isOwn { hasOwnSnapshot = true } else { hasPeer = true }
      guard try available(url) else {
        waiting = true
        if url.lastPathComponent == ownURL.lastPathComponent { canPublish = false }
        continue
      }
      let snapshot = try coordinatedRead(url) {
        try JSONDecoder().decode(Entries.self, from: Data(contentsOf: $0))
      }
      if url.lastPathComponent == ownURL.lastPathComponent { published = snapshot }
      newest.merge(snapshot) { $0.revision < $1.revision ? $1 : $0 }
    }

    var incoming: Entries = [:]
    var downloads: [String: AvatarDownload] = [:]
    var nextSnapshot = published
    for (lane, entry) in newest {
      try Task.checkCancellation()
      if entries[lane].map({ $0.revision < entry.revision }) ?? true {
        let names = Set(entry.avatar?.localFiles ?? [])
        let ready = try download(names, from: models, to: localModels)
        if ready == names.count {
          incoming[lane] = entry
        } else {
          waiting = true
          downloads[lane] = AvatarDownload(
            name: entry.avatar?.libraryName ?? "Custom model", ready: ready, total: names.count)
        }
      } else if canPublish, published[lane] != entry {
        if try upload(entry, from: localModels, to: models) {
          nextSnapshot[lane] = entry
        } else {
          waiting = true
        }
      }
    }
    if canPublish && (!hasOwnSnapshot || nextSnapshot != published) {
      let bytes = try JSONEncoder().encode(nextSnapshot)
      try coordinatedWrite(ownURL) { try bytes.write(to: $0, options: .atomic) }
    }
    return Update(
      entries: incoming, waitingForFiles: waiting, hasPeer: hasPeer, downloads: downloads)
  }

  private func upload(_ entry: AvatarProfileEntry, from local: URL, to cloud: URL) throws -> Bool {
    for name in Set(entry.avatar?.localFiles ?? []) {
      guard Self.isModelName(name) else { throw SyncError.invalidModel }
      let destination = cloud.appending(path: name)
      if files.fileExists(atPath: destination.path) { continue }
      let source = local.appending(path: name)
      guard files.fileExists(atPath: source.path) else { return false }
      try coordinatedWrite(destination) { output in
        if !files.fileExists(atPath: output.path) {
          try copyAtomically(source, to: output)
        }
      }
    }
    return true
  }

  private func download(_ names: Set<String>, from cloud: URL, to local: URL) throws -> Int {
    var ready = 0
    for name in names {
      guard Self.isModelName(name) else { throw SyncError.invalidModel }
      let destination = local.appending(path: name)
      if !files.fileExists(atPath: destination.path) {
        let source = cloud.appending(path: name)
        guard files.fileExists(atPath: source.path), try available(source) else { continue }
        try coordinatedRead(source) { try copyAtomically($0, to: destination) }
      }
      ready += 1
    }
    return ready
  }

  private func available(_ url: URL) throws -> Bool {
    let status = try url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
      .ubiquitousItemDownloadingStatus
    if status == .notDownloaded {
      try files.startDownloadingUbiquitousItem(at: url)
      return false
    }
    return true
  }

  private func copyAtomically(_ source: URL, to destination: URL) throws {
    let staging = destination.deletingLastPathComponent()
      .appending(path: ".\(UUID().uuidString).tmp")
    defer { try? files.removeItem(at: staging) }
    try files.copyItem(at: source, to: staging)
    try files.moveItem(at: staging, to: destination)
  }

  private func coordinatedRead<T>(_ url: URL, _ read: (URL) throws -> T) throws -> T {
    var error: NSError?
    var result: Result<T, Error>?
    NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &error) {
      coordinated in result = Result { try read(coordinated) }
    }
    if let error { throw error }
    guard let result else { throw SyncError.folderMoved }
    return try result.get()
  }

  private func coordinatedWrite(_ url: URL, _ write: (URL) throws -> Void) throws {
    var error: NSError?
    var result: Result<Void, Error>?
    NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &error) {
      coordinated in result = Result { try write(coordinated) }
    }
    if let error { throw error }
    guard let result else { throw SyncError.folderMoved }
    try result.get()
  }

  static func isModelName(_ name: String) -> Bool {
    name.hasSuffix(".usdz") && UUID(uuidString: String(name.dropLast(5))) != nil
  }

  private static func isDeviceSnapshot(_ url: URL) -> Bool {
    url.pathExtension == "json"
      && UUID(uuidString: url.deletingPathExtension().lastPathComponent) != nil
  }

  enum SyncError: LocalizedError {
    case folderMoved, invalidModel

    var errorDescription: String? {
      switch self {
      case .folderMoved: "Choose the sync folder again."
      case .invalidModel: "An avatar in the sync folder has an invalid model filename."
      }
    }
  }
}
