public struct Lookup {
  let name: String
  let enabled: () -> Bool
  let read: (String) throws -> Int

  public init(
    _ name: String, enabled: @escaping () -> Bool = { true },
    read: @escaping (String) throws -> Int
  ) {
    self.name = name
    self.enabled = enabled
    self.read = read
  }
}

public enum Proposal: Equatable, Sendable {
  case lookup(String, sku: String)
  case answer(String)
}

public enum Verdict: String, Codable, Sendable {
  case accept, retry, arguments, lookup, clarify, blocked
}

public struct Evidence: Equatable, Sendable {
  public let name: String
  public let sku: String
  public let count: Int
}

public struct Prompt: Sendable {
  public let question: String
  public let instructions: String
  public let tools: [String]
  public let evidence: [Evidence]
  public let required: String?
  public let rejectedSku: String?
}
