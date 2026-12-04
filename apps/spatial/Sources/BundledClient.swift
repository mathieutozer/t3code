import Foundation
import Network
import UniformTypeIdentifiers

final class BundledClient: Sendable {
  static let origin = URL(string: "http://127.0.0.1:17841")!

  private let listener: NWListener

  init(assets: URL) throws {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 17841)
    listener = try NWListener(using: parameters)
    let queue = DispatchQueue(
      label: "spatial-office.client", qos: .userInitiated, attributes: .concurrent)
    listener.newConnectionHandler = { connection in
      connection.start(queue: queue)
      Self.receive(connection, assets: assets)
    }
  }

  func start(onState: @escaping @Sendable (NWListener.State) -> Void) {
    listener.stateUpdateHandler = onState
    listener.start(queue: DispatchQueue(label: "spatial-office.listener"))
  }

  deinit { listener.cancel() }

  private static func receive(_ connection: NWConnection, assets: URL, previous: Data = Data()) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) {
      content, _, complete, error in
      var request = previous
      if let content { request.append(content) }
      if let headers = request.range(of: Data("\r\n\r\n".utf8)) {
        respond(
          connection, headers: String(decoding: request[..<headers.lowerBound], as: UTF8.self),
          assets: assets)
      } else if complete || error != nil || request.count >= 16_384 {
        connection.cancel()
      } else {
        receive(connection, assets: assets, previous: request)
      }
    }
  }

  private static func respond(_ connection: NWConnection, headers: String, assets: URL) {
    let lines = headers.components(separatedBy: "\r\n")
    let request = lines.first?.split(separator: " ") ?? []
    guard request.count == 3, request[0] == "GET" || request[0] == "HEAD",
      lines.dropFirst().contains(where: { $0.lowercased() == "host: 127.0.0.1:17841" }),
      request[1].hasPrefix("/"),
      let path = request[1].split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        .first?.removingPercentEncoding,
      !path.contains("\\"), !path.utf8.contains(0)
    else {
      write(connection, "400 Bad Request", type: "text/plain", body: Data())
      return
    }
    let parts = path.split(separator: "/")
    guard parts.first != "BotAvatar", !parts.contains(".."), !parts.contains(".") else {
      write(connection, "404 Not Found", type: "text/plain", body: Data())
      return
    }

    let requestedFile = assets.appending(path: parts.joined(separator: "/"))
    let file =
      requestedFile.pathExtension.isEmpty ? assets.appending(path: "index.html") : requestedFile
    guard let body = try? Data(contentsOf: file, options: .mappedIfSafe) else {
      write(connection, "404 Not Found", type: "text/plain", body: Data())
      return
    }

    let type: String
    switch file.pathExtension {
    case "js", "mjs": type = "text/javascript"
    case "css": type = "text/css"
    case "wasm": type = "application/wasm"
    case "webmanifest": type = "application/manifest+json"
    default:
      type =
        UTType(filenameExtension: file.pathExtension)?.preferredMIMEType
        ?? "application/octet-stream"
    }
    write(connection, "200 OK", type: type, body: body, head: request[0] == "HEAD")
  }

  private static func write(
    _ connection: NWConnection, _ status: String, type: String, body: Data, head: Bool = false
  ) {
    let header =
      "HTTP/1.1 \(status)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n"
    connection.batch {
      connection.send(
        content: Data(header.utf8), isComplete: head || body.isEmpty,
        completion: .contentProcessed { error in
          if error != nil || head || body.isEmpty { connection.cancel() }
        })
      if !head, !body.isEmpty {
        connection.send(
          content: body, isComplete: true,
          completion: .contentProcessed { _ in connection.cancel() })
      }
    }
  }
}
