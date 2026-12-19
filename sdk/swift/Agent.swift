import Foundation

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
}

public struct Agent {
  private let tools: [Lookup]
  private let generate: (Prompt) throws -> Proposal
  private let review: (Prompt, Proposal) throws -> Verdict

  public init(
    tools: [Lookup],
    generate: @escaping (Prompt) throws -> Proposal,
    review: @escaping (Prompt, Proposal) throws -> Verdict
  ) {
    self.tools = tools
    self.generate = generate
    self.review = review
  }

  public func run(_ question: String) throws -> String {
    guard Set(tools.map(\.name)).count == tools.count else { throw TurnError.invalidCatalog }
    let active = tools.filter { $0.enabled() }
    let catalog = active.map { Definition(name: $0.name) }
    let turn = try Turn.open(catalogJSON: json(catalog))
    defer { turn.close() }

    func authorized(_ name: String) throws -> Lookup {
      guard let tool = active.first(where: { $0.name == name }), tool.enabled()
      else { throw TurnError.forbidden }
      return tool
    }

    var rows: [Evidence] = []
    var offered: [String] = []
    var reviewPlan: Projection = [:]
    func prompt(_ instructions: String, _ plan: Projection) throws -> Prompt {
      for name in offered { _ = try authorized(name) }
      let evidence = try rows.enumerated().compactMap { index, row -> Evidence? in
        // Only a null projection authorizes the original count.
        guard case .some(nil) = plan[String(index)] else { return nil }
        _ = try authorized(row.name)
        return row
      }
      return Prompt(
        question: question, instructions: instructions, tools: offered, evidence: evidence)
    }

    var receipt = #"{"value":null}"#
    var proposed: Proposal?
    while true {
      let wire = try turn.step(receipt)
      let request = try JSONDecoder().decode(Request.self, from: Data(wire.utf8))
      if let next = request.generate {
        offered = next.tools
        reviewPlan = next.view.review
        let proposal = try generate(prompt(next.system, next.view.generation))
        proposed = proposal
        if case .lookup(let name, _) = proposal, !offered.contains(name) {
          throw TurnError.forbidden
        }
        receipt = try proposal.receipt()
      } else if let reviewRequest = request.review, let rubric = request.rubric,
        let proposed, reviewRequest.proposal == proposed
      {
        let verdict = try review(prompt(rubric, reviewPlan), proposed)
        receipt = try json(["value": verdict])
      } else if let batch = request.execute, batch.count == 1, let call = batch.first,
        proposed == .lookup(call.name, sku: call.args.sku)
      {
        let count = try authorized(call.name).read(call.args.sku)
        rows.append(Evidence(name: call.name, sku: call.args.sku, count: count))
        receipt = try json(["value": [count]])
      } else if let text = request.complete {
        for row in rows { _ = try authorized(row.name) }
        return text
      } else if let reason = request.stop {
        throw TurnError.stopped(reason)
      } else {
        throw TurnError.invalidRequest
      }
    }
  }
}
