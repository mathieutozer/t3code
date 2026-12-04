import CryptoKit
import Foundation

struct AvatarSource: Identifiable, Sendable {
  let id: String
  let name: String
  let base: URL
  let clips: [AvatarClip: URL]

  var files: [URL] { Array(Set([base] + Array(clips.values))) }

  func stamp() throws -> String {
    var digest = SHA256()
    for url in files.sorted(by: { $0.path < $1.path }) {
      let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
      let bytes = (attributes[.size] as? NSNumber)?.int64Value ?? 0
      let modified = (attributes[.modificationDate] as? Date)?.timeIntervalSinceReferenceDate ?? 0
      digest.update(data: Data("\(url.path)\n\(bytes)\n\(modified)\n".utf8))
    }
    return digest.finalize().description
  }
}

actor AvatarLibrary {
  static let agentDirectory = "T3 Lane Avatars"

  func sources(in folder: URL?) -> [AvatarSource] {
    #if os(macOS)
      let fromBot = botSources()
    #else
      let fromBot: [AvatarSource] = []
    #endif
    guard let folder else { return fromBot }
    let scoped = folder.startAccessingSecurityScopedResource()
    defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
    return fromBot + librarySources(in: folder.resolvingSymlinksInPath())
  }

  #if os(macOS)
    private struct BotModel: Decodable {
      let id: String
      let name: String
      let baseUSDZPath: String
      let clipUSDZPaths: [String: String]?
    }

    private func botSources() -> [AvatarSource] {
      let store = URL.applicationSupportDirectory.appending(path: "ChonkyBot/models_3d.json")
      guard let bytes = try? Data(contentsOf: store),
        let models = try? JSONDecoder().decode([BotModel].self, from: bytes)
      else { return [] }

      return models.compactMap { item in
        guard let base = Self.modelURL(item.baseUSDZPath) else { return nil }
        var clips: [AvatarClip: URL] = [:]
        for clip in AvatarClip.allCases {
          if let path = item.clipUSDZPaths?[clip.rawValue], let url = Self.modelURL(path) {
            clips[clip] = url
          }
        }
        return AvatarSource(id: "bot:" + item.id, name: item.name, base: base, clips: clips)
      }
    }

    private static func modelURL(_ path: String) -> URL? {
      let expanded = (path as NSString).expandingTildeInPath
      let url =
        expanded.hasPrefix("file:")
        ? URL(string: expanded)
        : expanded.hasPrefix("/") ? URL(fileURLWithPath: expanded) : nil
      guard let url, url.isFileURL, url.pathExtension.lowercased() == "usdz" else { return nil }
      return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

  #endif

  private func librarySources(in folder: URL) -> [AvatarSource] {
    let subfolders =
      (try? FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
        options: [.skipsHiddenFiles]))
      ?? []
    let directories = subfolders.filter { url in
      guard url.lastPathComponent != Self.agentDirectory,
        url.lastPathComponent != AvatarProfileSync.directoryName,
        let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
      else { return false }
      return values.isDirectory == true && values.isSymbolicLink != true
    }.sorted {
      $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending
    }
    return ([folder] + directories).compactMap { source(in: $0, agent: false) }
  }

  func agentSources(in folder: URL, lanes: [Lane.ID]) -> [Lane.ID: AvatarSource] {
    let scoped = folder.startAccessingSecurityScopedResource()
    defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
    return Dictionary(
      uniqueKeysWithValues: lanes.compactMap { lane in
        source(in: Self.agentFolder(in: folder, lane: lane), agent: true).map { (lane, $0) }
      })
  }

  static func agentFolder(in folder: URL, lane: Lane.ID) -> URL {
    let name = SHA256.hash(data: Data(lane.utf8)).map { String(format: "%02x", $0) }.joined()
    return folder.appending(path: agentDirectory).appending(path: name)
  }

  func importFiles(
    for source: AvatarSource, in folder: URL?, to destination: URL, matching stamp: String? = nil
  ) throws -> [URL: String] {
    let scoped = folder?.startAccessingSecurityScopedResource() == true
    defer { if scoped { folder?.stopAccessingSecurityScopedResource() } }
    var copied: [URL] = []
    do {
      var names: [URL: String] = [:]
      for file in source.files {
        try Task.checkCancellation()
        var coordinationError: NSError?
        var result: Result<String, Error>?
        NSFileCoordinator().coordinate(
          readingItemAt: file, options: .withoutChanges, error: &coordinationError
        ) { url in
          result = Result { try Office.copyModel(url, to: destination, recording: &copied) }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw CocoaError(.fileReadUnknown) }
        names[file] = try result.get()
      }
      try Task.checkCancellation()
      if let stamp, try source.stamp() != stamp { throw CancellationError() }
      return names
    } catch {
      for url in copied { try? FileManager.default.removeItem(at: url) }
      throw error
    }
  }

  private func source(in folder: URL, agent: Bool) -> AvatarSource? {
    let selected = folder.appending(path: "Avatar.usdz")
    if agent && !FileManager.default.fileExists(atPath: selected.path) { return nil }
    let files =
      (try? FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey],
        options: [.skipsHiddenFiles]))
      ?? []
    let models = files.filter { url in
      guard url.pathExtension.lowercased() == "usdz",
        let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
      else { return false }
      return values.isRegularFile == true && values.isSymbolicLink != true
    }.sorted {
      $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending
    }
    var clips: [AvatarClip: URL] = [:]
    var prefixLengths: [AvatarClip: Int] = [:]
    for url in models {
      let stem = url.deletingPathExtension().lastPathComponent
      let starts =
        [stem.startIndex]
        + stem.indices.filter { stem[$0] == "_" }.map {
          stem.index(after: $0)
        }
      for start in starts {
        guard let clip = AvatarClip.named(String(stem[start...])) else { continue }
        let prefixLength = stem.distance(from: stem.startIndex, to: start)
        if prefixLength < prefixLengths[clip, default: .max] {
          clips[clip] = url
          prefixLengths[clip] = prefixLength
        }
        break
      }
    }
    let primary = models.first(where: { $0.lastPathComponent == "Avatar.usdz" })
    // Bot exports can use a tiny stand-in mesh in the Idle file.
    let standing = models.first {
      let stem = $0.deletingPathExtension().lastPathComponent.lowercased()
      return stem == "stand_and_chat" || stem.hasSuffix("_stand_and_chat")
    }
    guard let base = agent ? primary : (primary ?? standing ?? clips[.idle] ?? models.first)
    else {
      return nil
    }
    let name = agent ? "Agent avatar" : folder.lastPathComponent
    return AvatarSource(id: base.path, name: name, base: base, clips: clips)
  }
}
