import SwiftUI

@main
struct SpatialOfficeApp: App {
  @State private var office = Office()

  var body: some Scene {
    #if os(visionOS)
      WindowGroup("Spatial Office", id: "office") {
        OfficeWindow(office: office)
      }
      .defaultSize(width: 1140, height: 760)
      .restorationBehavior(.disabled)

      WindowGroup("Spatial Office Settings", id: "office-settings") {
        OfficeSettingsView(office: office)
      }
      .defaultSize(width: 790, height: 630)
      .defaultLaunchBehavior(.suppressed)
      .restorationBehavior(.disabled)

      ImmersiveSpace(id: "room") {
        OfficeRoomView(office: office)
      }
      .immersionStyle(selection: .constant(.mixed), in: .mixed)
    #else
      Window("Spatial Office", id: "office") {
        OfficeWindow(office: office)
      }
      .defaultSize(width: 1140, height: 760)

      Settings { OfficeSettingsView(office: office) }
    #endif
  }
}

struct OfficeWindow: View {
  let office: Office
  @State private var windowID = UUID()
  #if os(visionOS)
    @Environment(\.openWindow) private var openWindow
  #endif

  var body: some View {
    Group {
      if office.browserWindow == windowID {
        OfficeBrowser(view: office.browser)
      } else {
        Button("Show T3 in this window") { office.browserWindow = windowID }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    #if os(macOS)
      .toolbar {
        QuickAvatarMenu(office: office)
        SettingsLink {
          Label("Spatial Office Settings", systemImage: "gearshape")
        }
      }
    #else
      .safeAreaInset(edge: .top, spacing: 0) {
        HStack {
          Spacer()
          PlaceInRoomButton(office: office)
          if !office.placed.isEmpty { RoomOptionsMenu(office: office) }
          QuickAvatarMenu(office: office)
          Button {
            openWindow(id: "office-settings")
          } label: {
            Label("Settings", systemImage: "gearshape")
            .labelStyle(.titleAndIcon)
          }
          .buttonStyle(.bordered)
          .accessibilityHint("Opens Spatial Office settings")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .background(.bar)
      }
    #endif
    .onAppear {
      if office.browserWindow == nil { office.browserWindow = windowID }
    }
    .onDisappear {
      if office.browserWindow == windowID { office.browserWindow = nil }
    }
    .task {
      office.startClient()
      await office.refreshAvatarLibrary()
    }
  }
}

struct QuickAvatarMenu: View {
  let office: Office

  var body: some View {
    Menu {
      ForEach(office.lanes) { lane in
        Menu(lane.title) { LaneAvatarChoices(office: office, lane: lane) }
      }
    } label: {
      Label("Assign Avatar", systemImage: "figure.stand")
    }
    .disabled(office.lanes.isEmpty)
  }
}

struct LaneAvatarChoices: View {
  let office: Office
  let lane: Lane

  var body: some View {
    let saved = office.savedAvatars
    if !saved.isEmpty {
      Section("Downloaded models") {
        ForEach(saved) { model in
          Button(model.name) { office.useSavedAvatar(model, for: lane.id) }
        }
      }
    }
    if !office.avatarSources.isEmpty {
      Section("Avatar library") {
        ForEach(office.avatarSources) { source in
          Button(source.name) { Task { await office.useAvatar(source, for: lane.id) } }
            .disabled(office.importingAvatar)
        }
      }
    }
    Section("Built-in avatars") {
      if office.hasBotAvatar { Button("Bot Robot") { assign(.bot) } }
      Button("Cobalt") { assign(.cobalt) }
      Button("Amber") { assign(.amber) }
      Button("Jade") { assign(.jade) }
    }
  }

  private func assign(_ style: Avatar.Style) {
    office[avatar: lane.id].style = style
    office.selectedLane = lane.id
  }
}

#if os(visionOS)
  struct PlaceInRoomButton: View {
    let office: Office
    var lane: Lane?
    @Environment(\.openImmersiveSpace) private var openRoom

    var body: some View {
      Button {
        Task { await placeTapped() }
      } label: {
        Label("Place in Room", systemImage: "person.and.background.dotted")
      }
      .buttonStyle(.borderedProminent)
      .disabled(office.lanes.isEmpty || office.openingRoom)
      .accessibilityHint("Places the current conversation’s avatar nearby")
    }

    private func placeTapped() async {
      guard let lane = lane ?? office.toolbarLane else { return }
      await office.placeInRoom(lane) {
        if case .opened = await openRoom(id: "room") { return true }
        return false
      }
    }
  }

  private struct RoomOptionsMenu: View {
    @Bindable var office: Office
    @Environment(\.dismissImmersiveSpace) private var dismissRoom

    var body: some View {
      Menu("Room Options", systemImage: "person.2") {
        Toggle("Look to Talk", isOn: $office.looksToTalk)
        ForEach(office.lanes.filter { office.placed.contains($0.id) }) { lane in
          Menu(lane.title) {
            Picker("Scale", selection: $office[avatar: lane.id].size) {
              Text("Tabletop").tag(Avatar.Size.tabletop)
              Text("Room").tag(Avatar.Size.room)
            }
            Button("Set on Floor") { office.requestRoomPlacement(.floor, lane: lane.id) }
            Button("Place on Surface") { office.requestRoomPlacement(.surface, lane: lane.id) }
            Button("Remove from Room", role: .destructive) { office.removeFromRoom(lane.id) }
          }
        }
        Button("Close Room") { Task { await dismissRoom() } }
      }
    }
  }
#endif
