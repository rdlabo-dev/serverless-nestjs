@main enum Replay {
    static func main() throws {
        guard CommandLine.arguments.count == 2, let steps = UInt32(CommandLine.arguments[1]),
              let catalog = readLine() else { throw TurnError.invalidCatalog }
        let turn = try Turn.open(steps: steps, catalogJSON: catalog)
        defer { turn.close() }
        while let receipt = readLine() {
            print(try turn.step(receipt))
        }
    }
}
