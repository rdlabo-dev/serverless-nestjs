import Foundation
import TurnProbe

public enum TurnError: Error {
  case invalidCatalog, invalidReceipt, closed, invalidRequest, forbidden
  case stopped(String)
}

/// One owner of a native handle. Access and the output copy are serialized with close.
public final class Turn {
  private let lock = NSLock()
  private var handle: OpaquePointer?

  private init(_ handle: OpaquePointer) { self.handle = handle }

  static func open(catalogJSON: String) throws -> Turn {
    try open(steps: turn_default_steps(), catalogJSON: catalogJSON)
  }

  public static func open(steps: UInt32, catalogJSON: String) throws -> Turn {
    guard let handle = catalogJSON.withCString({ turn_open(steps, $0, catalogJSON.utf8.count) })
    else { throw TurnError.invalidCatalog }
    return Turn(handle)
  }

  public func step(_ receiptJSON: String) throws -> String {
    try lock.withLock {
      guard let handle else { throw TurnError.closed }
      guard let output = receiptJSON.withCString({ turn_step(handle, $0, receiptJSON.utf8.count) })
      else { throw TurnError.invalidReceipt }
      return String(cString: output)
    }
  }

  public func close() {
    lock.withLock {
      if let handle {
        self.handle = nil
        turn_close(handle)
      }
    }
  }

  deinit { close() }
}
