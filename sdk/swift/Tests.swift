import Foundation

@main enum Tests {
  static func main() throws {
    // The runtime selects exactly one next step. Never choose one by field order.
    for wire in [
      #"{"complete":"partial","stop":"max_steps"}"#,
      #"{"execute":[]}"#,
      #"{"review":{"text":"missing rubric"}}"#,
    ] {
      do {
        _ = try JSONDecoder().decode(Request.self, from: Data(wire.utf8))
        preconditionFailure("Accepted invalid step: \(wire)")
      } catch is DecodingError {}
    }

    let view = try JSONDecoder().decode(Projection.self, from: Data(#"{"0":null,"1":{}}"#.utf8))
    precondition(view.includesOriginal(at: 0))
    precondition(!view.includesOriginal(at: 1))
    precondition(!view.includesOriginal(at: 2))

    let path = URL(fileURLWithPath: "test/fixtures/tool-contract/agent-reads.v1.json")
    let cases = try JSONDecoder().decode([Scenario].self, from: Data(contentsOf: path))
    for scenario in cases { try scenario.run() }

    let corrections = URL(
      fileURLWithPath: "test/fixtures/tool-contract/argument-correction.v1.json")
    for item in try JSONDecoder().decode([Correction].self, from: Data(contentsOf: corrections)) {
      try item.run()
    }

    var count = 12
    var calls = 0
    var allowed = true
    let tool = Lookup(
      "stock", enabled: { allowed },
      read: { sku in
        precondition(sku == "red")
        calls += 1
        return count
      })
    let agent = Agent(
      tools: [tool],
      generate: { prompt in
        precondition(prompt.tools == ["stock"])
        if let value = prompt.evidence.last {
          precondition(value.name == "stock" && value.sku == "red")
          return .answer("\(value.count) bottles")
        }
        return .lookup("stock", sku: "red")
      },
      review: { prompt, _ in
        if prompt.question == "revoke" { allowed = false }
        return .accept
      })
    for expected in [12, 11] {
      let result = try agent.run("How many red bottles?")
      precondition(result == "\(expected) bottles")
      count -= 1
    }
    do {
      _ = try agent.run("revoke")
      preconditionFailure()
    } catch TurnError.forbidden {}
    precondition(calls == 2)
    let hidden = Agent(
      tools: [tool],
      generate: { prompt in
        precondition(prompt.tools.isEmpty)
        return .lookup("stock", sku: "red")
      }, review: { _, _ in preconditionFailure() })
    do {
      _ = try hidden.run("hidden")
      preconditionFailure()
    } catch TurnError.forbidden {}
    precondition(calls == 2)

    let malformed = try Turn.open(steps: 1, catalogJSON: "[]")
    defer { malformed.close() }
    do {
      _ = try malformed.step("[]")
      preconditionFailure()
    } catch TurnError.invalidReceipt {}

    let turn = try Turn.open(steps: 1, catalogJSON: "[]")
    let first = try turn.step(#"{"value":null}"#)
    turn.close()
    turn.close()
    precondition(first.contains("generate"))
    do {
      _ = try turn.step("{}")
      preconditionFailure()
    } catch TurnError.closed {}
    print("Swift verified 12 → 11 bottles, revoked access and handle lifetime")
  }
}

private struct Scenario: Decodable {
  let name: String
  let generate: [String]
  let review: [Verdict]
  let reads: [String]

  func run() throws {
    var generations = generate.makeIterator()
    var reviews = review.makeIterator()
    var allowed = true
    var seen: [Evidence] = []
    let stock = Lookup(
      "stock", enabled: { allowed },
      read: { sku in
        let count = sku == "red" ? 12 : 4
        seen.append(Evidence(name: "stock", sku: sku, count: count))
        return count
      })
    let agent = Agent(
      tools: [stock],
      generate: { prompt in
        precondition(prompt.evidence == seen)
        guard let next = generations.next() else { preconditionFailure(name) }
        if next.hasPrefix("@") { return .lookup("stock", sku: String(next.dropFirst())) }
        return .answer(next)
      },
      review: { prompt, _ in
        precondition(prompt.evidence == seen)
        if name == "revoked" { allowed = false }
        guard let verdict = reviews.next() else { preconditionFailure(name) }
        return verdict
      })
    do {
      let text = try agent.run(name)
      precondition(name != "revoked" && text == generate.last)
    } catch TurnError.forbidden {
      precondition(name == "revoked")
    }
    precondition(seen.map(\.sku) == reads)
    precondition(generations.next() == nil && reviews.next() == nil)
  }
}

private struct Correction: Decodable {
  let question: String
  let initialSku: String

  func run() throws {
    var reads: [String] = []
    let inventory = ["red": 12, "white": 4]
    let stock = Lookup("stock") { sku in
      reads.append(sku)
      return inventory[sku]!
    }
    let agent = Agent(
      tools: [stock],
      generate: { prompt in
        if let row = prompt.evidence.last {
          precondition(prompt.required == nil && prompt.rejectedSku == nil)
          return .answer(String(row.count))
        }
        guard let rejected = prompt.rejectedSku else { return .lookup("stock", sku: initialSku) }
        precondition(rejected == initialSku && rejected != prompt.question)
        precondition(prompt.required == "stock")
        return .lookup("stock", sku: prompt.question)
      },
      review: { prompt, proposal in
        precondition(prompt.required == nil && prompt.rejectedSku == nil)
        if case .lookup(_, let sku) = proposal, sku != prompt.question { return .arguments }
        return .accept
      })
    let answer = try agent.run(question)
    precondition(reads == [question] && answer == String(inventory[question]!))
  }
}
