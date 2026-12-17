// Optional on-device probe. Each line starts a fresh session with fixed history.
import Foundation
import FoundationModels

@Generable
struct Choice {
    @Guide(description: "Name of the next tool to call, or none if no tool is needed.")
    var name: String
    @Guide(description: "Tool arguments as a JSON object string, or {} for none.")
    var arguments: String
}

guard SystemLanguageModel.default.isAvailable else { fatalError("On-device model unavailable") }
let instructions = CommandLine.arguments.contains("--answer")
    ? "Answer the latest user request. Respond with none and {} if you can answer directly, or select a tool if needed."
    : "Choose the next tool for the latest user request."
while let input = readLine() {
    let session = LanguageModelSession(instructions: instructions)
    let start = Date()
    let result = try await session.respond(to: input, generating: Choice.self,
                                          options: GenerationOptions(sampling: .greedy))
    let row: [String: Any] = ["name": result.content.name, "arguments": result.content.arguments,
                              "ms": Int(Date().timeIntervalSince(start) * 1000)]
    print(String(decoding: try JSONSerialization.data(withJSONObject: row), as: UTF8.self))
}
