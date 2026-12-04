import Foundation
import simd

/// Turns head-direction samples into speech boundaries. Silence is never a boundary.
nonisolated struct AvatarAttention {
  enum Event { case start, finish }
  private(set) var engaged = false
  private var awaySince: TimeInterval?
  private var lastSample: TimeInterval?

  mutating func sample(facing: Bool, at now: TimeInterval) -> Event? {
    // A gap in tracking isn't evidence that the person kept looking away.
    if let lastSample, now - lastSample > 0.35 { awaySince = nil }
    lastSample = now
    if facing {
      awaySince = nil
      guard !engaged else { return nil }
      engaged = true
      return .start
    }
    guard engaged else { return nil }
    guard let awaySince else {
      self.awaySince = now
      return nil
    }
    guard now - awaySince >= 1 else { return nil }
    self = Self()
    return .finish
  }

  /// Intersects the head's forward ray with the avatar's upright bounds, in metres from its feet.
  static func hitDistance(
    from origin: SIMD3<Float>, forward: SIMD3<Float>, size: SIMD3<Float>, engaged: Bool
  ) -> Float? {
    let center = SIMD3<Float>(0, size.y / 2, 0)
    let distance = simd_distance(origin, center)
    // Head pointing is coarser than eye pointing. Widen the target slightly during a turn.
    let margin = min(distance * (engaged ? 0.12 : 0.07), 0.24)
    let half = size / 2 + SIMD3(repeating: margin)
    var near: Float = 0
    var far = Float.infinity
    for axis in 0..<3 {
      let delta = center[axis] - origin[axis]
      if abs(forward[axis]) < 0.0001 {
        if abs(delta) > half[axis] { return nil }
      } else {
        let a = (delta - half[axis]) / forward[axis]
        let b = (delta + half[axis]) / forward[axis]
        near = max(near, min(a, b))
        far = min(far, max(a, b))
      }
    }
    return near <= far ? near : nil
  }
}
