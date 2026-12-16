import TurnProbe

enum ReplayError: Error { case invalidCatalog, invalidReceipt }

// One native turn per replay. Keep the handle local to its owner.
func replay() throws {
    guard let steps = UInt32(CommandLine.arguments[1]), let catalog = readLine(),
          let turn = catalog.withCString({ turn_open(steps, $0, catalog.utf8.count) })
    else { throw ReplayError.invalidCatalog }
    defer { turn_close(turn) }
    while let input = readLine() {
        guard let output = input.withCString({ turn_step(turn, $0, input.utf8.count) })
        else { throw ReplayError.invalidReceipt }
        print(String(cString: output))
    }
}

try replay()
