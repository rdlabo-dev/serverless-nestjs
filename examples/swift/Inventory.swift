import AgentInside

private func generate(_ prompt: Prompt) -> Proposal {
  precondition(prompt.tools == ["stock"])
  guard let row = prompt.evidence.first else { return .lookup("stock", sku: "red") }
  precondition(prompt.evidence.count == 1 && row.name == "stock" && row.sku == "red")
  precondition(row.count != 99)
  return .answer("\(row.count) bottles")
}

private enum InventoryError: Error { case unknownSKU }

var stock = ["north": ["red": 12], "south": ["red": 99]]
let signedInShop = "north"
var reads = 0

let lookup = Lookup("stock") { sku in
  reads += 1
  guard let count = stock[signedInShop]?[sku] else { throw InventoryError.unknownSKU }
  return count
}
let agent = Agent(
  tools: [lookup], generate: generate,
  review: { prompt, _ in
    precondition(!prompt.evidence.contains { $0.count == 99 })
    return .accept
  })

let question = "How many red bottles?"
let before = try agent.run(question)
precondition(before == "12 bottles" && reads == 1)
// The checkout records the sale outside the agent.
stock[signedInShop]?["red", default: 0] -= 1
let after = try agent.run(question)
precondition(after == "11 bottles" && reads == 2)
print("\(before) -> \(after)")
