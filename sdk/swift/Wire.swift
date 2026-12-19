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
struct Projection: Decodable {
  private struct Replacement: Decodable {}
  private let fields: [String: Replacement?]

  init() { fields = [:] }

  init(from decoder: Decoder) throws {
    fields = try [String: Replacement?](from: decoder)
  }

  func includesOriginal(at index: Int) -> Bool {
    if case .some(nil) = fields[String(index)] { return true }
    return false
  }
}

enum Request: Decodable {
  case generate(Generation)
  case review(Proposal, rubric: String)
  case execute(Call)
  case complete(String)
  case stop(String)

  static func decode(_ wire: String) throws -> Request {
    try JSONDecoder().decode(Self.self, from: Data(wire.utf8))
  }

  struct Generation: Decodable {
    struct View: Decodable {
      let generation: Projection
      let review: Projection
    }
    let view: View
    let tools: [String]
    let system: String
    let required: String?
    let rejectedArguments: Call.Input?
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
  private enum Step: String, CodingKey {
    case generate, review, execute, complete, stop, preview, approve, claim, reconcile
  }

  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: Step.self)
    guard fields.allKeys.count == 1, let step = fields.allKeys.first else {
      throw DecodingError.dataCorrupted(
        .init(codingPath: decoder.codingPath, debugDescription: "Expected one runtime step"))
    }
    switch step {
    case .preview, .approve, .claim, .reconcile:
      throw DecodingError.dataCorruptedError(
        forKey: step, in: fields, debugDescription: "Expected a read-only step")
    case .generate:
      self = .generate(try fields.decode(Generation.self, forKey: step))
    case .review:
      struct Instructions: Decodable { let rubric: String }
      let proposal = try fields.decode(Review.self, forKey: step).proposal
      self = .review(proposal, rubric: try Instructions(from: decoder).rubric)
    case .execute:
      let batch = try fields.decode([Call].self, forKey: step)
      guard batch.count == 1, let call = batch.first else {
        throw DecodingError.dataCorruptedError(
          forKey: step, in: fields, debugDescription: "Expected one lookup")
      }
      self = .execute(call)
    case .complete:
      self = .complete(try fields.decode(String.self, forKey: step))
    case .stop:
      self = .stop(try fields.decode(String.self, forKey: step))
    }
  }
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
