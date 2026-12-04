#if os(visionOS)
  import ARKit
  import AVFoundation
  import QuartzCore
  import RealityKit
  import SwiftUI

  struct OfficeRoomView: View {
    let office: Office
    @State private var room: OfficeRoom
    @Environment(\.dismissImmersiveSpace) private var dismiss
    @Environment(\.scenePhase) private var phase

    init(office: Office) {
      self.office = office
      _room = State(initialValue: OfficeRoom(office: office))
    }

    var body: some View {
      RealityView { content, _ in
        content.add(room.root)
        room.observeManipulation(in: content)
      } update: { _, attachments in
        for avatar in room.avatars {
          if let label = attachments.entity(for: avatar.id), label.parent !== avatar.label {
            label.components.set(BillboardComponent())
            avatar.label.addChild(label)
          }
        }
      } attachments: {
        ForEach(room.avatars) { avatar in
          Attachment(id: avatar.id) {
            VStack(spacing: 4) {
              Text(office.lanes.first { $0.id == avatar.id }?.title ?? "").font(.headline)
              Text(room.status(for: avatar)).font(.caption)
              if let text = room.caption(for: avatar) {
                Text(text).font(.caption)
              }
            }
            .lineLimit(4)
            .frame(maxWidth: 280)
            .padding()
            .glassBackgroundEffect()
            .allowsHitTesting(false)
          }
        }
      }
      .simultaneousGesture(
        SpatialTapGesture().targetedToAnyEntity().onEnded { tap in
          room.place(on: tap.entity, at: tap.convert(tap.location3D, from: .local, to: .scene))
        }
      )
      .task { await room.run() }
      .onChange(of: office.placed, initial: true) { _, placed in
        room.reconcile(placed)
        if placed.isEmpty { Task { await dismiss() } }
      }
      .onChange(of: office.roomPlacement) { _, request in
        if let request { room.handlePlacement(request) }
      }
      .onChange(of: office.profile.avatars) { _, _ in room.refreshModels() }
      .onChange(of: office.lanes, initial: true) { _, _ in room.refreshAnimations() }
      .onChange(of: office.replies) { previous, replies in
        for (lane, text) in replies where previous[lane] != text {
          room.receivedReply(text, from: lane)
        }
      }
      .onChange(of: office.speaksReplies) { _, enabled in
        if !enabled { room.stopSpeaking() }
      }
      .onChange(of: office.looksToTalk) { _, enabled in
        if !enabled { room.cancelTurn() }
      }
      .onChange(of: phase, initial: true) { _, phase in
        room.active = phase == .active
      }
      .onDisappear { room.stop() }
    }
  }

  @Observable @MainActor
  private final class OfficeRoomAvatar: Identifiable {
    let id: Lane.ID
    let placement = AvatarRoomPlacement()
    let label = Entity()
    private let body = Entity()
    private var bounds: BoundingBox?
    private var modelEntity: Entity?
    private var animations: [AvatarClip: AnimationResource] = [:]
    private var currentClip: AvatarClip?
    private var desiredClip = AvatarClip.idle
    private(set) var configuration: Avatar
    private(set) var issue: String?
    var placementIssue: String?
    var loadTask: Task<Void, Never>?

    init(id: Lane.ID, configuration: Avatar) {
      self.id = id
      self.configuration = configuration
      placement.feet.addChild(body)
      placement.feet.addChild(label)
      let color: UIColor =
        switch configuration.style {
        case .amber: .systemOrange
        case .jade: .systemMint
        default: .systemBlue
        }
      let robot = Self.robot(color: color)
      _ = setModel(robot)
      if configuration.style == .bot || configuration.style == .model {
        issue = "Loading avatar…"
      }
    }

    func load(using office: Office) async {
      let configuration = self.configuration
      await office.repairLegacyAvatar(configuration, for: id)
      guard !Task.isCancelled, configuration.hasSameModel(as: office[avatar: id]) else { return }
      do {
        let model = try await makeModel(office, configuration: configuration)
        guard !Task.isCancelled else { return }
        guard setModel(model) else { throw CocoaError(.fileReadCorruptFile) }
        issue = nil
        for animation in model.availableAnimations {
          if let name = animation.name, let clip = AvatarClip.named(name) {
            animations[clip] = animation
          }
        }
        animations[.idle] = animations[.idle] ?? model.availableAnimations.first
        play(desiredClip)

        for clip in AvatarClip.allCases {
          guard !Task.isCancelled else { return }
          let clipURL: URL?
          if configuration.style == .bot {
            clipURL = clip == .idle ? nil : Office.botClipURL(clip)
          } else if configuration.style == .model, let name = configuration.localClips?[clip],
            name != configuration.localModel
          {
            clipURL = try? office.modelFile(named: name)
          } else {
            clipURL = nil
          }
          guard let clipURL else { continue }
          if let carrier = try? await Entity(contentsOf: clipURL),
            let resource = carrier.availableAnimations.first
          {
            guard !Task.isCancelled else { return }
            resource.store(in: model)
            animations[clip] = resource
            if currentClip == clip { currentClip = nil }
            play(desiredClip)
          } else if !Task.isCancelled {
            issue = "Couldn’t load the \(clip.rawValue) animation."
          }
        }
      } catch {
        guard !Task.isCancelled else { return }
        _ = setModel(Self.robot(color: .systemBlue))
        issue = "Model unavailable. Showing Cobalt."
      }
    }

    private func setModel(_ model: Entity) -> Bool {
      let container = Entity()
      container.addChild(model)
      let bounds = container.visualBounds(relativeTo: container)
      let extents = bounds.extents
      guard extents.x.isFinite, extents.y.isFinite, extents.z.isFinite, extents.y > 0 else {
        return false
      }
      modelEntity?.stopAllAnimations()
      modelEntity?.removeFromParent()
      modelEntity = model
      body.addChild(model)
      self.bounds = bounds
      animations.removeAll()
      currentClip = nil
      scale(to: configuration.size)
      model.components.set(GroundingShadowComponent(castsShadow: true))
      return true
    }

    func reconfigure(_ next: Avatar, using office: Office) {
      let sameModel = configuration.hasSameModel(as: next)
      let changedSize = configuration.size != next.size
      configuration = next
      if !sameModel {
        issue = "Loading avatar…"
        loadTask?.cancel()
        loadTask = Task { [weak self] in await self?.load(using: office) }
      } else if changedSize {
        scale(to: next.size)
      }
    }

    func play(_ clip: AvatarClip) {
      desiredClip = clip
      let available = animations[clip] == nil ? AvatarClip.idle : clip
      guard available != currentClip, let modelEntity, let animation = animations[available] else {
        return
      }
      currentClip = available
      modelEntity.playAnimation(animation.repeat(), transitionDuration: 0.7, startsPaused: false)
    }

    func scale(to size: Avatar.Size) {
      configuration.size = size
      guard let bounds else { return }
      placement.resetScale()
      label.scale = .one
      let scale: Float = (size == .tabletop ? 0.25 : 1.25) / bounds.extents.y
      body.scale = SIMD3(repeating: scale)
      body.position = -SIMD3(bounds.center.x, bounds.min.y, bounds.center.z) * scale
      placement.resizeTarget(to: simd_max(bounds.extents * scale, SIMD3(repeating: 0.01)))
      label.position.y = bounds.extents.y * scale + 0.08
    }

    private func makeModel(_ office: Office, configuration: Avatar) async throws -> Entity {
      switch configuration.style {
      case .cobalt: return Self.robot(color: .systemBlue)
      case .amber: return Self.robot(color: .systemOrange)
      case .jade: return Self.robot(color: .systemMint)
      case .bot:
        guard let url = Office.botClipURL(.idle) else { throw CocoaError(.fileNoSuchFile) }
        return try await Entity(contentsOf: url)
      case .model:
        if let name = configuration.localModel {
          return try await Entity(contentsOf: office.modelFile(named: name))
        }
        guard
          let url = URL(
            string: configuration.modelURL.trimmingCharacters(in: .whitespacesAndNewlines)),
          url.scheme == "https", url.host != nil, url.user == nil, url.password == nil
        else { throw URLError(.badURL) }
        let (download, response) = try await URLSession.shared.download(from: url)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
          http.url?.scheme == "https"
        else { throw URLError(.badServerResponse) }
        let file = URL.temporaryDirectory.appending(path: UUID().uuidString + ".usdz")
        try FileManager.default.moveItem(at: download, to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        return try await Entity(contentsOf: file)
      }
    }

    private static func robot(color: UIColor) -> Entity {
      let robot = Entity()
      let shell = SimpleMaterial(color: color, roughness: 0.28, isMetallic: true)
      let face = SimpleMaterial(color: .black, roughness: 0.55, isMetallic: false)
      let light = SimpleMaterial(color: .white, roughness: 0.35, isMetallic: false)
      func part(_ size: SIMD3<Float>, at position: SIMD3<Float>, material: SimpleMaterial) {
        let entity = ModelEntity(
          mesh: .generateBox(size: size, cornerRadius: 0.035), materials: [material])
        entity.position = position
        robot.addChild(entity)
      }
      part([0.42, 0.36, 0.24], at: [0, 0.62, 0], material: shell)
      part([0.31, 0.17, 0.06], at: [0, 0.63, 0.12], material: face)
      part([0.045, 0.067, 0.025], at: [-0.081, 0.64, 0.154], material: light)
      part([0.045, 0.067, 0.025], at: [0.081, 0.64, 0.154], material: light)
      part([0.29, 0.27, 0.21], at: [0, 0.28, 0], material: shell)
      part([0.10, 0.16, 0.14], at: [-0.086, 0.08, 0.045], material: shell)
      part([0.10, 0.16, 0.14], at: [0.086, 0.08, 0.045], material: shell)
      return robot
    }
  }

  @Observable @MainActor
  private final class OfficeRoom {
    let office: Office
    let root = Entity()
    private(set) var avatars: [OfficeRoomAvatar] = []
    private let surfaces = RoomSurfaces()
    private weak var pendingPlacement: OfficeRoomAvatar?
    private let session = ARKitSession()
    private let world = WorldTrackingProvider()
    private let planes = PlaneDetectionProvider(alignments: [.horizontal])
    private var subscriptions: [EventSubscription] = []

    private let dictation = RoomDictation()
    private let speaker = AVSpeechSynthesizer()
    private var queuedReplies: [(Lane.ID, String)] = []
    private var utterances: [ObjectIdentifier: Lane.ID] = [:]
    private var speaking: ObjectIdentifier?
    @ObservationIgnored private lazy var speechObserver = OfficeSpeechObserver {
      [weak self] id, started in
      self?.speechChanged(id, started: started)
    }
    private var attention = AvatarAttention()
    private var listener: OfficeRoomAvatar?
    private var draft = ""
    private var finishing: Task<Void, Never>?
    var active = false {
      didSet {
        if !active {
          cancelTurn()
          stopSpeaking()
        }
      }
    }

    init(office: Office) {
      self.office = office
      speaker.delegate = speechObserver
      root.addChild(surfaces.root)
      surfaces.acceptsPlacementInput = false
    }

    func reconcile(_ ids: [Lane.ID]) {
      for avatar in avatars where !ids.contains(avatar.id) { remove(avatar) }
      for id in ids where !avatars.contains(where: { $0.id == id }) {
        add(id)
      }
    }

    private func add(_ id: Lane.ID) {
      let avatar = OfficeRoomAvatar(id: id, configuration: office.avatar(for: id))
      avatars.append(avatar)
      root.addChild(avatar.placement.feet)
      avatar.loadTask = Task { await avatar.load(using: office) }
      refreshAnimations()
    }

    private func remove(_ avatar: OfficeRoomAvatar) {
      if listener === avatar { cancelTurn() }
      if pendingPlacement === avatar { finishPlacement() }
      avatar.loadTask?.cancel()
      avatar.placement.feet.removeFromParent()
      avatars.removeAll { $0 === avatar }
    }

    func refreshModels() {
      for avatar in avatars { avatar.reconfigure(office.avatar(for: avatar.id), using: office) }
    }

    func refreshAnimations() {
      let spokenLane = speaking.flatMap { utterances[$0] }
      let activities = Dictionary(
        uniqueKeysWithValues: office.lanes.map { ($0.id, $0.activity ?? .idle) })
      for avatar in avatars {
        avatar.play(avatar.id == spokenLane ? .wave : activities[avatar.id]?.clip ?? .idle)
      }
    }

    func handlePlacement(_ request: Office.RoomPlacement) {
      guard let avatar = avatars.first(where: { $0.id == request.lane }) else { return }
      if listener === avatar { cancelTurn() }
      avatar.placementIssue = nil
      switch request.action {
      case .nearby:
        if pendingPlacement === avatar { finishPlacement() }
        avatar.placement.resetPosition()
      case .floor:
        if avatar.placement.snapFeet(using: surfaces, floorOnly: true) {
          if pendingPlacement === avatar { finishPlacement() }
        } else {
          avatar.placementIssue = "Look at the floor beneath the avatar and try again."
        }
      case .surface:
        pendingPlacement?.placement.keepHere()
        avatar.placement.beginPlacement()
        pendingPlacement = avatar
        surfaces.acceptsPlacementInput = true
      }
    }

    private func finishPlacement() {
      pendingPlacement = nil
      surfaces.acceptsPlacementInput = false
    }

    func place(on target: Entity, at point: SIMD3<Float>) {
      guard let avatar = pendingPlacement, avatar.placement.feet.isEnabled,
        let head = headPose()
      else { return }
      if target === avatar.placement.feet {
        avatar.placement.keepHere()
        avatar.placement.snapFeet(using: surfaces)
      } else if target.parent === surfaces.root {
        avatar.placement.place(on: target, at: point, head: head)
      } else {
        return
      }
      finishPlacement()
    }

    func observeManipulation(in content: RealityViewContent) {
      subscriptions = [
        content.subscribe(to: ManipulationEvents.WillBegin.self) { [weak self] event in
          guard let self, let avatar = avatars.first(where: { $0.placement.feet === event.entity })
          else { return }
          if listener === avatar { cancelTurn() }
          avatar.placementIssue = nil
          avatar.placement.beginManipulation()
          if pendingPlacement === avatar { finishPlacement() }
        },
        content.subscribe(to: ManipulationEvents.DidUpdateTransform.self) { [weak self] event in
          guard let avatar = self?.avatars.first(where: { $0.placement.feet === event.entity })
          else { return }
          avatar.placement.keepUpright()
          avatar.label.setScale(.one, relativeTo: nil)
        },
        content.subscribe(to: ManipulationEvents.WillEnd.self) { [weak self] event in
          guard let self, let avatar = avatars.first(where: { $0.placement.feet === event.entity })
          else { return }
          avatar.placement.endManipulation()
          avatar.placement.snapFeet(using: surfaces)
        },
      ]
    }

    func run() async {
      guard WorldTrackingProvider.isSupported else {
        office.notice = "Room placement requires world tracking on Apple Vision Pro."
        return
      }
      defer { session.stop() }
      do {
        let permission = await session.requestAuthorization(for: [.worldSensing])
        let detectsPlanes =
          PlaneDetectionProvider.isSupported && permission[.worldSensing] == .allowed
        if detectsPlanes {
          try await session.run([world, planes])
        } else {
          try await session.run([world])
          office.notice = "Allow World Sensing to place avatars on detected surfaces."
        }
        async let updates: Void = updateSurfaces(enabled: detectsPlanes)
        while !Task.isCancelled {
          sample()
          try await Task.sleep(for: .milliseconds(80))
        }
        await updates
      } catch {
        if !Task.isCancelled {
          office.notice = "Room tracking could not start. Check World Sensing in Settings."
        }
      }
    }

    private func updateSurfaces(enabled: Bool) async {
      guard enabled else { return }
      for await update in planes.anchorUpdates {
        guard !Task.isCancelled else { return }
        let anchor = update.anchor
        if update.event == .removed || anchor.surfaceClassification == .ceiling {
          surfaces.remove(id: anchor.id)
          for avatar in avatars { avatar.placement.surfaceRemoved(id: anchor.id) }
        } else {
          let transform = anchor.originFromAnchorTransform
          guard let mesh = try? await MeshResource(from: anchor),
            let shape = try? await ShapeResource.generateStaticMesh(from: mesh), !Task.isCancelled
          else { continue }
          surfaces.update(
            id: anchor.id, transform: transform, shape: shape,
            isFloor: anchor.surfaceClassification == .floor
          )
          for avatar in avatars {
            avatar.placement.surfaceUpdated(id: anchor.id, transform: transform)
          }
        }
      }
    }

    private func headPose() -> simd_float4x4? {
      guard world.state == .running,
        let anchor = world.queryDeviceAnchor(atTimestamp: CACurrentMediaTime()), anchor.isTracked
      else { return nil }
      return anchor.originFromAnchorTransform
    }

    private func sample() {
      guard let pose = headPose() else {
        cancelTurn()
        return
      }
      for avatar in avatars where !avatar.placement.feet.isEnabled {
        let occupied = avatars.filter { $0.placement.feet.isEnabled }.map {
          $0.placement.feet.position
        }
        avatar.placement.showPreview(
          from: pose, tabletop: avatar.configuration.size == .tabletop, avoiding: occupied)
        if pendingPlacement !== avatar {
          avatar.placement.keepHere()
          avatar.placement.snapFeet(using: surfaces, floorOnly: avatar.configuration.size == .room)
        }
      }
      guard active, office.looksToTalk, !speaker.isSpeaking else {
        cancelTurn()
        return
      }
      if let listener, !office.lanes.contains(where: { $0.id == listener.id && $0.connected }) {
        cancelTurn()
      }
      guard finishing == nil else { return }
      if let error = dictation.errorMessage, listener != nil {
        office.notice = error
        office.looksToTalk = false
        cancelTurn()
        return
      }
      let target = avatars.compactMap { avatar -> (OfficeRoomAvatar, Float)? in
        guard office.lanes.contains(where: { $0.id == avatar.id && $0.connected }),
          !office.awaiting.contains(avatar.id),
          let distance = avatar.placement.hitDistance(from: pose, engaged: listener === avatar)
        else { return nil }
        return (avatar, distance)
      }.min { $0.1 < $1.1 }?.0
      guard let avatar = listener ?? target else { return }
      switch attention.sample(facing: target === avatar, at: CACurrentMediaTime()) {
      case .start:
        listener = avatar
        draft = ""
        dictation.start { [weak self] in self?.draft = $0 }
      case .finish:
        finishing = Task {
          await dictation.stop()
          guard !Task.isCancelled else { return }
          let message = draft.trimmingCharacters(in: .whitespacesAndNewlines)
          let shouldSend =
            dictation.errorMessage == nil && active && office.looksToTalk && !message.isEmpty
          clearTurn()
          if shouldSend { await office.send(message, to: avatar.id) }
        }
      case nil: break
      }
    }

    func status(for avatar: OfficeRoomAvatar) -> String {
      if let issue = avatar.issue { return issue }
      if !avatar.placement.placed { return "Pinch a surface or the avatar to place it" }
      if let issue = avatar.placementIssue { return issue }
      if !office.lanes.contains(where: { $0.id == avatar.id && $0.connected }) { return "Offline" }
      if listener === avatar { return dictation.statusMessage }
      if speaking.flatMap({ utterances[$0] }) == avatar.id { return "Speaking" }
      switch office.lanes.first(where: { $0.id == avatar.id })?.activity {
      case .queued: return "Queued"
      case .working: return "Working"
      case .waiting: return "Needs your attention"
      default: break
      }
      if office.awaiting.contains(avatar.id) { return "Waiting for reply…" }
      return office.looksToTalk ? "Face the avatar to talk" : "Look to talk is off"
    }

    func caption(for avatar: OfficeRoomAvatar) -> String? {
      if listener === avatar, !draft.isEmpty { return draft }
      return office.replies[avatar.id]
    }

    func receivedReply(_ text: String, from lane: Lane.ID) {
      guard active, office.speaksReplies, office.placed.contains(lane) else { return }
      if listener != nil { queuedReplies.append((lane, text)) } else { speak(text, from: lane) }
    }

    private func speak(_ text: String, from lane: Lane.ID) {
      guard office.placed.contains(lane) else { return }
      let utterance = AVSpeechUtterance(string: String(text.prefix(4_000)))
      utterances[ObjectIdentifier(utterance)] = lane
      speaker.speak(utterance)
    }

    private func speechChanged(_ id: ObjectIdentifier, started: Bool) {
      guard utterances[id] != nil else { return }
      if started {
        speaking = id
      } else {
        utterances[id] = nil
        if speaking == id { speaking = nil }
      }
      refreshAnimations()
    }

    func stopSpeaking() {
      speaker.stopSpeaking(at: .immediate)
      queuedReplies = []
      utterances = [:]
      speaking = nil
      refreshAnimations()
    }

    private func clearTurn() {
      listener = nil
      finishing = nil
      draft = ""
      attention = AvatarAttention()
      if active && office.speaksReplies {
        for (lane, text) in queuedReplies { speak(text, from: lane) }
      }
      queuedReplies = []
    }

    func cancelTurn() {
      guard listener != nil else { return }
      finishing?.cancel()
      dictation.cancel()
      clearTurn()
    }

    func stop() {
      active = false
      session.stop()
      for avatar in avatars { avatar.loadTask?.cancel() }
      for subscription in subscriptions { subscription.cancel() }
      subscriptions = []
      office.clearRoom()
    }
  }
  @MainActor
  private final class OfficeSpeechObserver: NSObject, AVSpeechSynthesizerDelegate {
    let changed: (ObjectIdentifier, Bool) -> Void

    init(changed: @escaping (ObjectIdentifier, Bool) -> Void) {
      self.changed = changed
    }

    nonisolated func speechSynthesizer(
      _ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance
    ) {
      report(utterance, started: true)
    }

    nonisolated func speechSynthesizer(
      _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
    ) {
      report(utterance, started: false)
    }

    nonisolated func speechSynthesizer(
      _ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance
    ) {
      report(utterance, started: false)
    }

    private nonisolated func report(_ utterance: AVSpeechUtterance, started: Bool) {
      let id = ObjectIdentifier(utterance)
      Task { @MainActor in changed(id, started) }
    }
  }
#endif
