import Foundation

@main enum Tests {
    static func main() throws {
        var count = 12
        var calls = 0
        var allowed = true
        let tool = Lookup("stock", enabled: { allowed }) { sku in
            precondition(sku == "red")
            calls += 1
            return count
        }
        let agent = Agent(model: { question, request in
            switch request {
            case let .generate(names, results, _):
                precondition(names == ["stock"])
                if let value = results.last { return .answer("\(value) bottles") }
                return .lookup("stock", sku: "red")
            case .review:
                if question == "revoke" { allowed = false }
                return .accept
            }
        }, tools: [tool])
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
        let hidden = Agent(model: { _, request in
            guard case .generate(let names, _, _) = request, names.isEmpty else { preconditionFailure() }
            return .lookup("stock", sku: "red")
        }, tools: [tool])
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
