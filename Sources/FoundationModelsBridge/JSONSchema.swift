import FoundationModels

/// Translates the subset of JSON Schema that `DynamicGenerationSchema` can express.
enum JSONSchema {
    struct UnsupportedError: Error, CustomStringConvertible {
        var description: String
    }

    private static let annotations: Set = [
        "$schema", "$id", "$comment", "$defs", "definitions", "title", "description", "examples", "default",
    ]

    private static let keywordsByType: [String: Set<String>] = [
        "object": ["properties", "required", "additionalProperties"],
        "array": ["items", "minItems", "maxItems"],
        "string": ["pattern"],
        "integer": ["minimum", "maximum"],
        "number": ["minimum", "maximum"],
        "boolean": [],
        "null": [],
    ]

    /// The schema for a response that is a string matching `pattern`.
    static func generationSchema(pattern: String) throws -> GenerationSchema {
        let root = DynamicGenerationSchema(type: String.self, guides: [try guide(pattern, name: "Response")])
        return try GenerationSchema(root: root, dependencies: [])
    }

    static func generationSchema(from source: String, name: String = "Response") throws -> GenerationSchema {
        let root = try JSONValue(parsing: source)
        let definitions = (root["$defs"] ?? root["definitions"])?.members ?? []
        return try GenerationSchema(
            root: convert(root, name: name),
            dependencies: definitions.map { try convert($0.value, name: $0.key) }
        )
    }

    private static let keywords = keywordsByType.values.reduce(
        annotations.union(["$ref", "anyOf", "enum", "const", "type"])
    ) { $0.union($1) }

    private static func convert(_ schema: JSONValue, name: String) throws -> DynamicGenerationSchema {
        guard let members = schema.members else {
            throw UnsupportedError(description: "\(name) must be a schema object.")
        }
        try allow(keywords, in: members, name: name)
        let description = schema["description"]?.string

        if let reference = schema["$ref"]?.string {
            try allow(["$ref"], in: members, name: name)
            guard let prefix = ["#/$defs/", "#/definitions/"].first(where: reference.hasPrefix) else {
                throw UnsupportedError(
                    description: "\(name) refers to \(reference). Only local definitions are supported."
                )
            }
            return DynamicGenerationSchema(referenceTo: String(reference.dropFirst(prefix.count)))
        }
        if let choices = schema["anyOf"]?.elements {
            try allow(["anyOf"], in: members, name: name)
            return DynamicGenerationSchema(
                name: name,
                description: description,
                anyOf: try choices.enumerated().map { try convert($1, name: "\(name)\($0 + 1)") }
            )
        }
        if let values = schema["enum"]?.elements {
            try allowString(["enum"], in: schema, name: name)
            let strings = values.compactMap(\.string)
            guard strings.count == values.count else {
                throw UnsupportedError(description: "\(name) has an enum with values other than strings.")
            }
            return DynamicGenerationSchema(name: name, description: description, anyOf: strings)
        }
        if let constant = schema["const"] {
            try allowString(["const"], in: schema, name: name)
            guard let string = constant.string else {
                throw UnsupportedError(description: "\(name) has a const that isn't a string.")
            }
            return DynamicGenerationSchema(type: String.self, guides: [.constant(string)])
        }

        if case .array(let types) = schema["type"] {
            let names = types.compactMap(\.string)
            try allow(names.reduce(["type"]) { $0.union(keywordsByType[$1] ?? []) }, in: members, name: name)
            let choices = types.map { type in
                let keywords = type.string.flatMap { keywordsByType[$0] } ?? []
                return JSONValue.object(members.filter { keywords.contains($0.key) } + [("type", type)])
            }
            let union = JSONValue.object([("anyOf", .array(choices))] + members.filter { $0.key == "description" })
            return try convert(union, name: name)
        }
        guard let type = schema["type"]?.string else {
            throw UnsupportedError(description: "\(name) needs a type.")
        }
        guard let keywords = keywordsByType[type] else {
            throw UnsupportedError(description: "\(name) has an unknown type, \(type).")
        }
        try allow(keywords.union(["type"]), in: members, name: name)

        switch type {
        case "object":
            let properties = schema["properties"]?.members ?? []
            let required = Set(schema["required"]?.elements?.compactMap(\.string) ?? [])
            if let missing = required.subtracting(properties.map(\.key)).sorted().first {
                throw UnsupportedError(description: "\(name) requires \(missing), which isn't in its properties.")
            }
            return DynamicGenerationSchema(
                name: name,
                description: description,
                properties: try properties.map {
                    DynamicGenerationSchema.Property(
                        name: $0.key,
                        description: $0.value["description"]?.string,
                        schema: try convert($0.value, name: "\(name).\($0.key)"),
                        isOptional: !required.contains($0.key)
                    )
                }
            )
        case "array":
            guard let items = schema["items"] else {
                throw UnsupportedError(description: "\(name) is an array without items.")
            }
            return DynamicGenerationSchema(
                arrayOf: try convert(items, name: "\(name).items"),
                minimumElements: try integer("minItems", of: schema, name: name),
                maximumElements: try integer("maxItems", of: schema, name: name)
            )
        case "string":
            let guides = try schema["pattern"]?.string.map { [try guide($0, name: name)] }
            return DynamicGenerationSchema(type: String.self, guides: guides ?? [])
        case "integer":
            let minimum = try integer("minimum", of: schema, name: name)
            let maximum = try integer("maximum", of: schema, name: name)
            return DynamicGenerationSchema(
                type: Int.self,
                guides: [minimum.map { .minimum($0) }, maximum.map { .maximum($0) }].compactMap(\.self)
            )
        case "number":
            let minimum = try number("minimum", of: schema, name: name)
            let maximum = try number("maximum", of: schema, name: name)
            return DynamicGenerationSchema(
                type: Double.self,
                guides: [minimum.map { .minimum($0) }, maximum.map { .maximum($0) }].compactMap(\.self)
            )
        case "boolean":
            return DynamicGenerationSchema(type: Bool.self)
        default:
            return .null
        }
    }

    private static func guide(_ pattern: String, name: String) throws -> GenerationGuide<String> {
        do {
            return .pattern(try Regex(pattern))
        } catch {
            throw UnsupportedError(description: "\(name) has a pattern that isn't a valid regular expression.")
        }
    }

    private static func allow(
        _ keywords: Set<String>,
        in members: [(key: String, value: JSONValue)],
        name: String
    ) throws {
        if let keyword = members.map(\.key).first(where: { !keywords.contains($0) && !annotations.contains($0) }) {
            throw UnsupportedError(description: "\(name) uses \(keyword), which isn't supported there.")
        }
    }

    /// `enum` and `const` take only strings, so the only type that fits them is `string`.
    private static func allowString(_ keywords: Set<String>, in schema: JSONValue, name: String) throws {
        try allow(keywords.union(["type"]), in: schema.members ?? [], name: name)
        if let type = schema["type"], type != .string("string") {
            throw UnsupportedError(description: "\(name) uses enum or const with a type other than string.")
        }
    }

    private static func integer(_ keyword: String, of schema: JSONValue, name: String) throws -> Int? {
        guard let value = schema[keyword] else { return nil }
        guard let number = value.number, let integer = Int(exactly: number) else {
            throw UnsupportedError(description: "\(name) has a \(keyword) that isn't an integer.")
        }
        return integer
    }

    private static func number(_ keyword: String, of schema: JSONValue, name: String) throws -> Double? {
        guard let value = schema[keyword] else { return nil }
        guard let number = value.number else {
            throw UnsupportedError(description: "\(name) has a \(keyword) that isn't a number.")
        }
        return number
    }
}

extension ResponseConstraint {
    func generationSchema() throws -> GenerationSchema {
        switch self {
        case .schema(let source): try JSONSchema.generationSchema(from: source)
        case .pattern(let pattern): try JSONSchema.generationSchema(pattern: pattern)
        }
    }
}
