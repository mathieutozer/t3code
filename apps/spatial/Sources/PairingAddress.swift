import Foundation

struct PairingAddress {
  let address: URL
  let code: String

  init?(input: String, code suppliedCode: String) {
    var value = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return nil }
    if let wrapper = URLComponents(string: value),
      wrapper.scheme?.lowercased().hasPrefix("t3code") == true, wrapper.host == "pair"
    {
      guard let wrapped = wrapper.queryItems?.first(where: { $0.name == "pairingUrl" })?.value
      else { return nil }
      value = wrapped
    }
    if !value.contains("://") {
      guard let host = URLComponents(string: "http://" + value)?.host else { return nil }
      let numericHost =
        host.contains(":")
        || host.split(separator: ".").count == 4
          && host.split(separator: ".").allSatisfy { UInt8($0) != nil }
      value = (numericHost ? "http://" : "https://") + value
    }
    guard var url = URLComponents(string: value) else { return nil }
    let query = url.queryItems ?? []
    let fragment = url.percentEncodedFragment.flatMap {
      URLComponents(string: "http://127.0.0.1/?" + $0)?.queryItems
    }
    let token =
      fragment?.first(where: { $0.name == "token" })?.value
      ?? query.first(where: { $0.name == "token" })?.value
    if url.path == "/pair", let host = query.first(where: { $0.name == "host" })?.value {
      guard let target = URLComponents(string: host) else { return nil }
      url = target
    }
    guard ["http", "https"].contains(url.scheme?.lowercased()),
      let host = url.host, !host.isEmpty, url.user == nil, url.password == nil
    else { return nil }

    url.path = ""
    url.query = nil
    url.fragment = nil
    guard let address = url.url else { return nil }
    let trimmedCode = suppliedCode.trimmingCharacters(in: .whitespacesAndNewlines)
    code =
      trimmedCode.isEmpty
      ? token?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" : trimmedCode
    guard !code.isEmpty else { return nil }
    self.address = address
  }

  func localURL(origin: URL) -> URL? {
    guard var url = URLComponents(url: origin, resolvingAgainstBaseURL: false) else { return nil }
    url.path = "/pair"
    url.queryItems = [URLQueryItem(name: "host", value: address.absoluteString)]
    var fragment = URLComponents()
    fragment.queryItems = [URLQueryItem(name: "token", value: code)]
    url.percentEncodedFragment = fragment.percentEncodedQuery
    return url.url
  }
}
