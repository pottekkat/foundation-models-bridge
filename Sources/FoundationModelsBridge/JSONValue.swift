import Foundation

/// A JSON value whose objects keep their keys in source order.
enum JSONValue: Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([(key: String, value: JSONValue)])

    subscript(key: String) -> JSONValue? {
        members?.first { $0.key == key }?.value
    }

    var members: [(key: String, value: JSONValue)]? {
        if case .object(let members) = self { members } else { nil }
    }

    var elements: [JSONValue]? {
        if case .array(let elements) = self { elements } else { nil }
    }

    var string: String? {
        if case .string(let string) = self { string } else { nil }
    }

    var number: Double? {
        if case .number(let number) = self { number } else { nil }
    }

    static func == (lhs: JSONValue, rhs: JSONValue) -> Bool {
        switch (lhs, rhs) {
        case (.null, .null): true
        case (.bool(let a), .bool(let b)): a == b
        case (.number(let a), .number(let b)): a == b
        case (.string(let a), .string(let b)): a == b
        case (.array(let a), .array(let b)): a == b
        case (.object(let a), .object(let b)): a.elementsEqual(b) { $0.key == $1.key && $0.value == $1.value }
        default: false
        }
    }
}

extension JSONValue {
    struct SyntaxError: Error {}

    /// Foundation validates the text first, so the scanner only has to walk well-formed JSON.
    init(parsing text: String) throws {
        let data = Data(text.utf8)
        _ = try JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)
        var scanner = Scanner(bytes: Array(data))
        self = try scanner.value()
    }

    private struct Scanner {
        let bytes: [UInt8]
        var index = 0

        mutating func value() throws -> JSONValue {
            skipWhitespace()
            switch bytes[index] {
            case UInt8(ascii: "{"): return try object()
            case UInt8(ascii: "["): return try array()
            case UInt8(ascii: "\""): return .string(try string())
            case UInt8(ascii: "t"): index += 4; return .bool(true)
            case UInt8(ascii: "f"): index += 5; return .bool(false)
            case UInt8(ascii: "n"): index += 4; return .null
            default: return try number()
            }
        }

        private mutating func object() throws -> JSONValue {
            var members: [(key: String, value: JSONValue)] = []
            index += 1
            if try consume("}") { return .object(members) }
            repeat {
                skipWhitespace()
                let key = try string()
                try expect(":")
                members.append((key, try value()))
            } while try consume(",")
            try expect("}")
            return .object(members)
        }

        private mutating func array() throws -> JSONValue {
            var elements: [JSONValue] = []
            index += 1
            if try consume("]") { return .array(elements) }
            repeat {
                elements.append(try value())
            } while try consume(",")
            try expect("]")
            return .array(elements)
        }

        /// Finds the closing quote and lets `JSONDecoder` handle escapes.
        private mutating func string() throws -> String {
            let start = index
            index += 1
            while bytes[index] != UInt8(ascii: "\"") {
                index += bytes[index] == UInt8(ascii: "\\") ? 2 : 1
            }
            index += 1
            return try JSONDecoder().decode(String.self, from: Data(bytes[start..<index]))
        }

        private mutating func number() throws -> JSONValue {
            let start = index
            while index < bytes.count, "+-.0123456789eE".utf8.contains(bytes[index]) {
                index += 1
            }
            guard let number = Double(String(decoding: bytes[start..<index], as: UTF8.self)) else {
                throw SyntaxError()
            }
            return .number(number)
        }

        private mutating func consume(_ character: Unicode.Scalar) throws -> Bool {
            skipWhitespace()
            guard index < bytes.count else { throw SyntaxError() }
            guard bytes[index] == UInt8(ascii: character) else { return false }
            index += 1
            return true
        }

        private mutating func expect(_ character: Unicode.Scalar) throws {
            guard try consume(character) else { throw SyntaxError() }
        }

        private mutating func skipWhitespace() {
            while index < bytes.count, " \t\n\r".utf8.contains(bytes[index]) {
                index += 1
            }
        }
    }
}
