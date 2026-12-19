import Foundation

func json(_ value: some Encodable) throws -> String {
  String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
}

struct Definition: Encodable {
  struct Schema: Encodable {
    let type = "object"
    let properties = ["sku": ["type": "string"]]
    let required = ["sku"]
    let additionalProperties = false
  }
  let name: String
  let kind = "read"
  let parameters = Schema()
}

struct Call: Codable {
  struct Input: Codable {
    let sku: String
  }
  let name: String
  let args: Input
}

// Counts are scalar. A replacement means the original count must be omitted.
struct Replacement: Decodable {}
typealias Projection = [String: Replacement?]

struct Request: Decodable {
  struct Generation: Decodable {
    struct View: Decodable {
      let generation: Projection
      let review: Projection
    }
    let view: View
    let tools: [String]
    let system: String
  }

  struct Review: Decodable {
    let proposal: Proposal

    init(from decoder: Decoder) throws {
      struct Answer: Decodable { let text: String }
      if let answer = try? Answer(from: decoder) {
        proposal = .answer(answer.text)
      } else {
        let call = try Call(from: decoder)
        proposal = .lookup(call.name, sku: call.args.sku)
      }
    }
  }
  let generate: Generation?
  let review: Review?
  let rubric: String?
  let execute: [Call]?
  let complete: String?
  let stop: String?
}

extension Proposal {
  func receipt() throws -> String {
    switch self {
    case .lookup(let name, let sku):
      let call = Call(name: name, args: .init(sku: sku))
      return try json(["value": ["calls": [call]]])
    case .answer(let text):
      return try json(["value": ["text": text]])
    }
  }
}
