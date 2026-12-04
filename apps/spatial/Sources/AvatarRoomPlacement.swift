#if os(visionOS) || os(macOS)
  import Foundation
  import Observation
  import RealityKit
  import simd

  /// One collision-only copy of the room's horizontal surfaces for all of the avatars.
  @MainActor
  final class RoomSurfaces {
    let root = Entity()

    private static let floor = CollisionGroup(rawValue: 1 << 8)
    private static let otherSurface = CollisionGroup(rawValue: 1 << 9)
    var acceptsPlacementInput = true {
      didSet {
        for surface in root.children { surface.components.set(inputTarget) }
      }
    }
    private var inputTarget: InputTargetComponent {
      var target = InputTargetComponent()
      target.isEnabled = acceptsPlacementInput
      return target
    }

    func update(id: UUID, transform: simd_float4x4, shape: ShapeResource, isFloor: Bool = false) {
      let surface = root.findEntity(named: id.uuidString) ?? Entity()
      surface.name = id.uuidString
      surface.transform = Transform(matrix: transform)
      let filter = CollisionFilter(group: isFloor ? Self.floor : Self.otherSurface, mask: .all)
      surface.components.set(CollisionComponent(shapes: [shape], mode: .default, filter: filter))
      surface.components.set(inputTarget)
      if surface.parent == nil { root.addChild(surface) }
    }

    /// Cast against the detected mesh so the avatar cannot snap past the edge of a tabletop.
    func support(at feet: SIMD3<Float>, floorOnly: Bool = false) -> CollisionCastHit? {
      let reach: Float = 0.2
      let mask = floorOnly ? Self.floor : Self.floor.union(Self.otherSurface)
      return root.scene?.raycast(
        origin: feet + [0, reach, 0], direction: [0, -1, 0], length: floorOnly ? 10 : reach * 2,
        query: .all, mask: mask, relativeTo: nil
      ).min { abs($0.position.y - feet.y) < abs($1.position.y - feet.y) }
    }

    func remove(id: UUID) { root.findEntity(named: id.uuidString)?.removeFromParent() }
  }

  @MainActor @Observable
  final class AvatarRoomPlacement {
    let feet = Entity()
    private(set) var placed = false
    private(set) var held = false
    private var support: (id: UUID, surfaceFromFeet: simd_float4x4)?
    private var lastUpright = simd_quatf(angle: 0, axis: [0, 1, 0])
    private var targetSize = SIMD3<Float>.zero

    init() {
      feet.isEnabled = false
      feet.components.set(InputTargetComponent())
      #if os(visionOS)
        var manipulation = ManipulationComponent()
        manipulation.releaseBehavior = .stay
        manipulation.dynamics.translationBehavior = .unconstrained
        manipulation.dynamics.primaryRotationBehavior = .unconstrained
        manipulation.dynamics.secondaryRotationBehavior = .unconstrained
        manipulation.dynamics.scalingBehavior = .unconstrained
        feet.components.set(manipulation)
      #endif
    }

    func resizeTarget(to size: SIMD3<Float>) {
      targetSize = size
      let shape = ShapeResource.generateBox(size: size).offsetBy(translation: [0, size.y / 2, 0])
      feet.components.set(CollisionComponent(shapes: [shape]))
    }

    func showPreview(from head: simd_float4x4, tabletop: Bool, avoiding others: [SIMD3<Float>] = [])
    {
      guard !feet.isEnabled else { return }
      let eye = head.columns.3
      let x = head.columns.0
      let z = head.columns.2
      let horizontal = SIMD3<Float>(x.x, 0, x.z)
      let right = simd_normalize(
        simd_length_squared(horizontal) > 0.001 ? horizontal : SIMD3(z.z, 0, -z.x))
      let forward = SIMD3(right.z, 0, -right.x)
      let offset: Float = tabletop ? 0.36 : 0.95
      var point = SIMD3(eye.x, eye.y, eye.z) + forward * (tabletop ? 0.75 : 1.65) + right * offset
      point.y = tabletop ? eye.y - 0.4 : 0
      let first = point
      // Alternate sides of the window until a new arrival has a spot of its own.
      for slot in 1...(others.count + 1) {
        guard others.contains(where: { simd_distance($0, point) < offset }) else { break }
        let column = Float(slot / 2 + 1) * (slot.isMultiple(of: 2) ? 1 : -1)
        point = first + right * ((column - 1) * offset)
      }
      orientFeet(at: point, toward: head)
      feet.isEnabled = true
    }

    func place(on surface: Entity, at point: SIMD3<Float>, head: simd_float4x4) {
      guard feet.isEnabled, let id = UUID(uuidString: surface.name) else { return }
      orientFeet(at: point, toward: head)
      attach(to: surface, id: id, at: point)
    }

    private func attach(to surface: Entity, id: UUID, at point: SIMD3<Float>) {
      feet.setPosition(point, relativeTo: nil)
      support = (id, feet.transformMatrix(relativeTo: surface))
      placed = true
    }

    func keepHere() { placed = true }

    func beginManipulation() {
      // Later plane refinements must never undo the person's move, rotation, or scale.
      support = nil
      keepUpright()
      placed = true
      held = true
    }

    /// Extract the twist around world up, preserving the previous heading at the 180° singularity.
    func keepUpright() {
      let rotation = feet.orientation(relativeTo: nil)
      if abs(rotation.imag.x) + abs(rotation.imag.z) < 0.000001 {
        lastUpright = rotation
        return
      }
      let length = hypot(rotation.imag.y, rotation.real)
      if length > 0.0001 {
        lastUpright = simd_quatf(
          ix: 0, iy: rotation.imag.y / length, iz: 0, r: rotation.real / length)
      }
      feet.setOrientation(lastUpright, relativeTo: nil)
    }

    @discardableResult
    func snapFeet(using surfaces: RoomSurfaces, floorOnly: Bool = false) -> Bool {
      guard feet.isEnabled,
        let hit = surfaces.support(at: feet.position(relativeTo: nil), floorOnly: floorOnly),
        let id = UUID(uuidString: hit.entity.name)
      else { return false }
      keepUpright()
      attach(to: hit.entity, id: id, at: hit.position)
      return true
    }

    func endManipulation() {
      keepUpright()
      held = false
    }

    func resetPosition() {
      beginPlacement()
      feet.isEnabled = false
    }

    func beginPlacement() {
      support = nil
      placed = false
    }

    func surfaceUpdated(id: UUID, transform: simd_float4x4) {
      if let support, support.id == id {
        feet.setTransformMatrix(transform * support.surfaceFromFeet, relativeTo: nil)
        keepUpright()
      }
    }

    func surfaceRemoved(id: UUID) {
      if support?.id == id { support = nil }
    }

    func resetScale() {
      feet.scale = .one
      if var support {
        var transform = Transform(matrix: support.surfaceFromFeet)
        transform.scale = .one
        support.surfaceFromFeet = transform.matrix
        self.support = support
      }
    }

    /// Distance along the head ray to this avatar after its latest move, turn, or two-hand resize.
    func hitDistance(from head: simd_float4x4, engaged: Bool) -> Float? {
      guard placed, feet.isEnabled, !held else { return nil }
      let world = Transform(matrix: feet.transformMatrix(relativeTo: nil))
      var rigid = world
      rigid.scale = .one
      let local = rigid.matrix.inverse * head
      let p = local.columns.3
      let z = local.columns.2
      return AvatarAttention.hitDistance(
        from: [p.x, p.y, p.z], forward: [-z.x, -z.y, -z.z],
        size: targetSize * world.scale, engaged: engaged)
    }

    private func orientFeet(at point: SIMD3<Float>, toward head: simd_float4x4) {
      let eye = head.columns.3
      feet.setPosition(point, relativeTo: nil)
      feet.setOrientation(
        simd_quatf(angle: atan2(eye.x - point.x, eye.z - point.z), axis: [0, 1, 0]), relativeTo: nil
      )
    }
  }
#endif
