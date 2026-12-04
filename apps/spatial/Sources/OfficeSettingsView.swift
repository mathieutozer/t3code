import SwiftUI
import UniformTypeIdentifiers

#if os(macOS)
  import AppKit
#endif

struct OfficeSettingsView: View {
  @Bindable var office: Office
  @State private var pane: Pane? = .avatars
  @State private var pairingCode = ""
  @State private var importing: AssetImport?
  @State private var assetImportPresented = false
  @State private var profileImportPresented = false
  @State private var syncFolderPresented = false
  @State private var avatarFolderPresented = false
  @State private var exportPresented = false
  @State private var exportDocument: OfficeProfileDocument?
  @Environment(\.openWindow) private var openWindow
  #if os(visionOS)
    @Environment(\.dismissImmersiveSpace) private var closeRoom
  #endif

  private enum Pane: String, CaseIterable, Identifiable {
    case connection = "Connection"
    case avatars = "Avatars"
    #if os(visionOS)
      case room = "Room"
    #endif
    case profiles = "Profiles"

    var id: Self { self }

    var icon: String {
      switch self {
      case .connection: "network"
      case .avatars: "figure.stand"
      #if os(visionOS)
        case .room: "visionpro"
      #endif
      case .profiles: "square.stack"
      }
    }
  }

  private enum AssetImport {
    case model(Lane.ID)
    case clip(Lane.ID, AvatarClip)
  }

  var body: some View {
    NavigationSplitView {
      List(Pane.allCases, selection: $pane) { entry in
        Label(entry.rawValue, systemImage: entry.icon).tag(entry)
      }
      .listStyle(.sidebar)
      .navigationTitle("Spatial Office")
      .navigationSplitViewColumnWidth(min: 168, ideal: 184)
    } detail: {
      Form {
        switch pane ?? .avatars {
        case .connection: connectionSettings
        case .avatars: avatarSettings
        #if os(visionOS)
          case .room: roomSettings
        #endif
        case .profiles: profileSettings
        }
        if let notice = office.notice { Text(notice).foregroundStyle(.secondary) }
      }
      .formStyle(.grouped)
      .navigationTitle((pane ?? .avatars).rawValue)
    }
    .frame(minWidth: 650, idealWidth: 760, minHeight: 465, idealHeight: 560)
    .task(id: pane) {
      if pane == .avatars || pane == .profiles { await office.refreshAvatarLibrary() }
    }
    .fileImporter(
      isPresented: $assetImportPresented,
      allowedContentTypes: [.usdz],
      onCompletion: importAsset
    )
    .fileExporter(
      isPresented: $exportPresented, document: exportDocument,
      contentType: .json, defaultFilename: "Spatial Office"
    ) { result in
      exportDocument = nil
      if case .failure(let error) = result { office.notice = error.localizedDescription }
    }
  }

  private var connectionSettings: some View {
    Section("Add environment") {
      TextField("Server address or pairing link", text: $office.serverAddress)
        .onSubmit(connectTapped)
      SecureField("Pairing code", text: $pairingCode)
        .onSubmit(connectTapped)
      Button("Pair", action: connectTapped)
        .disabled(!office.clientReady || office.serverAddress.isEmpty)
    }
  }

  private var avatarSettings: some View {
    Group {
      Section("Active lanes") {
        if office.lanes.isEmpty {
          Button("Add environment") { pane = .connection }
        } else {
          Picker("Lane", selection: $office.selectedLane) {
            Text("Select a lane").tag(Lane.ID?.none)
            ForEach(office.lanes) { lane in Text(lane.title).tag(Optional(lane.id)) }
          }
        }
      }
      librarySettings
      if let lane = office.selected {
        let avatar = $office[avatar: lane.id]
        Section("Appearance") {
          Picker("Avatar", selection: avatar.style) {
            if office.hasBotAvatar || avatar.wrappedValue.style == .bot {
              Text("Bot Robot").tag(Avatar.Style.bot)
            }
            Text("Cobalt").tag(Avatar.Style.cobalt)
            Text("Amber").tag(Avatar.Style.amber)
            Text("Jade").tag(Avatar.Style.jade)
            Text(avatar.wrappedValue.libraryName ?? "Custom model").tag(Avatar.Style.model)
          }
          if !office.avatarSources.isEmpty {
            Menu("Choose From Avatar Library") {
              ForEach(office.avatarSources) { source in
                Button(source.name) { Task { await office.useAvatar(source, for: lane.id) } }
              }
            }
            .disabled(office.importingAvatar)
          }
          if avatar.wrappedValue.style == .model {
            if avatar.wrappedValue.localModel == nil {
              TextField("HTTPS USDZ model URL", text: avatar.modelURL)
            } else {
              Button("Use URL instead") {
                avatar.wrappedValue.localModel = nil
                avatar.wrappedValue.libraryName = nil
              }
            }
            Button("Import USDZ…") { beginImport(.model(lane.id)) }
          }
          Menu("Assign Avatar") { LaneAvatarChoices(office: office, lane: lane) }
          Picker("Scale", selection: avatar.size) {
            Text("Tabletop").tag(Avatar.Size.tabletop)
            Text("Room").tag(Avatar.Size.room)
          }
        }
        if avatar.wrappedValue.style == .model {
          Section("Animation clips") {
            ForEach(AvatarClip.allCases, id: \.self) { clip in
              LabeledContent(clip.rawValue) {
                if avatar.wrappedValue.localClips?[clip] != nil {
                  Button("Replace…") { beginImport(.clip(lane.id, clip)) }
                  Button("Clear") { avatar.wrappedValue.localClips?[clip] = nil }
                } else {
                  Button("Import…") { beginImport(.clip(lane.id, clip)) }
                }
              }
            }
          }
        }
        #if os(macOS)
          if office.hasAvatarFolder {
            Section("Agent avatar") {
              Button("Copy Avatar Instructions") { copyAgentInstructions(for: lane) }
            }
          }
        #endif
        Section("Lane actions") {
          #if os(visionOS)
            if office.placed.contains(lane.id) {
              Button("Remove avatar") { office.removeFromRoom(lane.id) }
            } else {
              PlaceInRoomButton(office: office, lane: lane)
            }
          #endif
          Button("Open conversation") { Task { await showLane(lane, action: "open") } }
          Button("Open preview") { Task { await showLane(lane, action: "preview") } }
        }
      }
    }
  }

  private var librarySettings: some View {
    Section("Avatar library") {
      if let folder = office.avatarFolderName ?? office.syncFolderName {
        LabeledContent("Folder", value: folder)
      }
      Button("Choose Avatar Folder…") { avatarFolderPresented = true }
        .fileImporter(
          isPresented: $avatarFolderPresented, allowedContentTypes: [.folder],
          onCompletion: chooseAvatarFolder
        )
    }
  }

  private func chooseAvatarFolder(_ result: Result<URL, Error>) {
    do {
      try office.chooseAvatarFolder(result.get())
      Task { await office.refreshAvatarLibrary() }
    } catch {
      office.notice = error.localizedDescription
    }
  }

  #if os(macOS)
    private func copyAgentInstructions(for lane: Lane) {
      do {
        let folder = try office.agentAvatarFolder(for: lane.id)
        var text = """
          Create or export a 3D avatar as USDZ for this T3 lane in this folder:
          \(folder.path)

          Put optional Idle.usdz, Wave.usdz, Walking.usdz, and Running.usdz clips for the same rig beside the model. Move the finished base model into the folder as Avatar.usdz last. Spatial Office will apply the avatar automatically.
          """
        let builder = FileManager.default.homeDirectoryForCurrentUser
          .appending(path: "code/Trippy/App/Bot/Tools/make_avatar.py")
        if FileManager.default.isReadableFile(atPath: builder.path) {
          text +=
            "\n\nBot’s existing avatar generator is at \(builder.path). If you are generating a new model with ComfyUI, run it with your configured server and a turnaround sheet. Use a staging folder for its outputs, then copy the completed USDZ files as described above."
        }
        NSPasteboard.general.clearContents()
        if NSPasteboard.general.setString(text, forType: .string) {
          office.notice = "Avatar instructions copied. Paste them into this lane."
        }
      } catch {
        office.notice = error.localizedDescription
      }
    }
  #endif

  #if os(visionOS)
    private var roomSettings: some View {
      Section("Room") {
        Toggle("Look to talk", isOn: $office.looksToTalk)
        Toggle("Read replies aloud", isOn: $office.speaksReplies)
        Button("Leave office") { Task { await closeRoom() } }
          .disabled(office.placed.isEmpty)
      }
    }

  #endif

  private var profileSettings: some View {
    Group {
      Section("Automatic sync") {
        LabeledContent("Status", value: office.syncStatus)
        if let checked = office.lastSyncCheck {
          LabeledContent("Last checked") { Text(checked, style: .time) }
        }
        if let folder = office.syncFolderName { LabeledContent("Folder", value: folder) }
        Button(office.syncFolderName == nil ? "Choose iCloud Drive Folder…" : "Change Sync Folder…")
        {
          syncFolderPresented = true
        }
        .fileImporter(
          isPresented: $syncFolderPresented, allowedContentTypes: [.folder],
          onCompletion: chooseSyncFolder
        )
        if office.syncFolderName != nil {
          Button("Turn Off Sync on This Device", action: office.stopProfileSync)
        }
        Text("Choose the same iCloud Drive folder on your Mac and Vision Pro.")
          .foregroundStyle(.secondary)
      }
      Section("Model downloads") {
        ForEach(office.avatarDownloads.keys.sorted(), id: \.self) { laneID in
          if let download = office.avatarDownloads[laneID] {
            ProgressView(value: Double(download.ready), total: Double(download.total)) {
              Text(download.name)
            } currentValueLabel: {
              Text("\(download.ready) of \(download.total) files ready")
            }
          }
        }
        ForEach(office.savedAvatars) { model in
          LabeledContent(model.name, value: "On this device")
        }
        if office.avatarDownloads.isEmpty && office.savedAvatars.isEmpty {
          Text("Assign an avatar from your library to save a copy here.")
            .foregroundStyle(.secondary)
        }
      }
      #if os(visionOS)
        librarySettings
        if !office.avatarSources.isEmpty {
          Section("Models in avatar folder") {
            ForEach(office.avatarSources) { source in
              Text(source.name)
            }
          }
        }
      #endif
      Section("Avatar profiles") {
        Button("Import profile…") { profileImportPresented = true }
        Button("Export profile…", action: exportTapped)
      }
      .fileImporter(
        isPresented: $profileImportPresented,
        allowedContentTypes: [.json],
        onCompletion: importProfile
      )
    }
  }

  private func chooseSyncFolder(_ result: Result<URL, Error>) {
    do {
      try office.chooseSyncFolder(result.get())
      Task { await office.refreshAvatarLibrary() }
    } catch {
      office.notice = error.localizedDescription
    }
  }

  private func connectTapped() {
    guard office.connect(code: pairingCode) else { return }
    pairingCode = ""
    showOfficeWindow()
  }

  private func showLane(_ lane: Lane, action: String) async {
    if await office.command(action, lane: lane.id) { showOfficeWindow() }
  }

  private func showOfficeWindow() {
    #if os(macOS)
      openWindow(id: "office")
    #else
      if office.browserWindow == nil { openWindow(id: "office") }
    #endif
  }

  private func exportTapped() {
    do {
      exportDocument = try office.exportProfile()
      exportPresented = true
    } catch {
      office.notice = error.localizedDescription
    }
  }

  private func beginImport(_ request: AssetImport) {
    importing = request
    assetImportPresented = true
  }

  private func importAsset(_ result: Result<URL, Error>) {
    defer { importing = nil }
    do {
      let url = try result.get()
      switch importing {
      case .model(let lane): try office.importModel(from: url, for: lane)
      case .clip(let lane, let clip): try office.importClip(clip, from: url, for: lane)
      case nil: break
      }
    } catch {
      office.notice = error.localizedDescription
    }
  }
  private func importProfile(_ result: Result<URL, Error>) {
    do {
      try office.loadProfile(from: result.get())
    } catch {
      office.notice = error.localizedDescription
    }
  }
}
