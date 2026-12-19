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

    var readResults: [Evidence] = []
    var offeredTools: [String] = []
    var reviewPlan = Projection()
    func prompt(_ instructions: String, _ plan: Projection, generation: Request.Generation? = nil)
      throws -> Prompt
    {
      for name in offeredTools { _ = try authorized(name) }
      let evidence = try readResults.enumerated().compactMap { index, row -> Evidence? in
        guard plan.includesOriginal(at: index) else { return nil }
        _ = try authorized(row.name)
        return row
      }
      return Prompt(
        question: question, instructions: instructions, tools: offeredTools, evidence: evidence,
        required: generation?.required, rejectedSku: generation?.rejectedArguments?.sku)
    }

    var receipt = #"{"value":null}"#
    var proposed: Proposal?
    while true {
      switch try Request.decode(turn.step(receipt)) {
      case .generate(let next):
        offeredTools = next.tools
        reviewPlan = next.view.review
        let proposal = try generate(prompt(next.system, next.view.generation, generation: next))
        if case .lookup(let name, _) = proposal, !offeredTools.contains(name) {
          throw TurnError.forbidden
        }
        proposed = proposal
        receipt = try proposal.receipt()
      case .review(let proposal, let rubric):
        guard proposal == proposed else { throw TurnError.invalidRequest }
        let verdict = try review(prompt(rubric, reviewPlan), proposal)
        receipt = try json(["value": verdict])
      case .execute(let call):
        guard proposed == .lookup(call.name, sku: call.args.sku) else {
          throw TurnError.invalidRequest
        }
        let count = try authorized(call.name).read(call.args.sku)
        readResults.append(Evidence(name: call.name, sku: call.args.sku, count: count))
        receipt = try json(["value": [count]])
      case .complete(let text):
        for row in readResults { _ = try authorized(row.name) }
        return text
      case .stop(let reason):
        throw TurnError.stopped(reason)
      }
    }
  }
}
