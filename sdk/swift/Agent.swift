import Foundation

public struct Lookup {
    let name: String
    let enabled: () -> Bool
    let read: (String) throws -> Int

    public init(_ name: String, enabled: @escaping () -> Bool = { true },
                read: @escaping (String) throws -> Int) {
        self.name = name
        self.enabled = enabled
        self.read = read
    }
}

public enum Proposal: Equatable {
    case lookup(String, sku: String)
    case answer(String)
    case accept, retry
}

public enum Request {
    case generate(tools: [String], evidence: [Int], system: String)
    case review(Proposal, evidence: [Int], rubric: String)
}

/// Synchronous desktop prototype for typed, read-only lookups.
public struct Agent {
    private typealias Object = [String: Any]
    private let model: (String, Request) throws -> Proposal
    private let tools: [Lookup]

    public init(model: @escaping (String, Request) throws -> Proposal, tools: [Lookup]) {
        self.model = model
        self.tools = tools
    }

    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
    }

    public func run(_ question: String) throws -> String {
        let schema: Object = ["type": "object", "properties": ["sku": ["type": "string"]],
                              "required": ["sku"], "additionalProperties": false]
        let active = tools.filter { $0.enabled() }
        guard Set(tools.map(\.name)).count == tools.count else { throw TurnError.invalidCatalog }
        let catalog: [Object] = active.map { ["name": $0.name, "kind": "read", "parameters": schema] }
        let turn = try Turn.open(steps: 5, catalogJSON: json(catalog))
        defer { turn.close() }

        func authorized(_ name: String) throws -> Lookup {
            guard let tool = active.first(where: { $0.name == name }), tool.enabled()
            else { throw TurnError.forbidden }
            return tool
        }

        var rows: [(String, Int)] = []
        func evidence(_ plan: Object) throws -> [Int] {
            try rows.enumerated().compactMap { index, row in
                guard plan[String(index)] is NSNull else { return nil }
                _ = try authorized(row.0)
                return row.1
            }
        }

        var receipt: Any = NSNull()
        var reviewPlan: Object = [:]
        var proposed: Proposal?
        while true {
            let wire = try turn.step(json(["value": receipt]))
            guard let request = try JSONSerialization.jsonObject(with: Data(wire.utf8)) as? Object
            else { throw TurnError.invalidRequest }
            if let generate = request["generate"] as? Object,
               let names = generate["tools"] as? [String], let system = generate["system"] as? String,
               let view = generate["view"] as? [String: Object],
               let generation = view["generation"], let review = view["review"] {
                reviewPlan = review
                let visible = names.filter { name in active.contains { $0.name == name && $0.enabled() } }
                let proposal = try model(question, .generate(tools: visible, evidence: evidence(generation), system: system))
                proposed = proposal
                switch proposal {
                case let .lookup(name, sku):
                    guard visible.contains(name) else { throw TurnError.forbidden }
                    receipt = ["calls": [["name": name, "args": ["sku": sku]] as Object]]
                case let .answer(text): receipt = ["text": text]
                default: throw TurnError.invalidReceipt
                }
            } else if let review = request["review"] as? Object, let rubric = request["rubric"] as? String,
                      let proposed {
                if let name = review["name"] as? String { _ = try authorized(name) }
                switch try model(question, .review(proposed, evidence: evidence(reviewPlan), rubric: rubric)) {
                case .accept: receipt = "accept"
                case .retry: receipt = "retry"
                default: throw TurnError.invalidReceipt
                }
            } else if let batch = request["execute"] as? [Object], batch.count == 1,
                      let name = batch[0]["name"] as? String, let args = batch[0]["args"] as? Object,
                      args.count == 1, let sku = args["sku"] as? String, proposed == .lookup(name, sku: sku) {
                let count = try authorized(name).read(sku)
                rows.append((name, count))
                receipt = [count]
            } else if let complete = request["complete"] as? String {
                for (name, _) in rows { _ = try authorized(name) }
                return complete
            } else if let stop = request["stop"] as? String {
                throw TurnError.stopped(stop)
            } else {
                throw TurnError.invalidRequest
            }
        }
    }
}
