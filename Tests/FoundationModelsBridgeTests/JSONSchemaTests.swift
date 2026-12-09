import Foundation
import Testing

@testable import FoundationModelsBridge

struct JSONSchemaTests {
    @Test func translatesSupportedKeywords() throws {
        let source = ##"""
            {
              "$schema": "https://json-schema.org/draft/2020-12/schema",
              "type": "object",
              "properties": {
                "name": {"type": "string", "description": "A name"},
                "age": {"type": ["integer", "null"], "minimum": 0, "maximum": 150},
                "score": {"type": "number", "minimum": 0.5},
                "mood": {"enum": ["happy", "sad"]},
                "kind": {"const": "person"},
                "active": {"type": "boolean"},
                "tags": {"type": "array", "items": {"$ref": "#/$defs/Tag"}, "minItems": 1, "maxItems": 3},
                "either": {"anyOf": [{"type": "string"}, {"type": "integer"}]}
              },
              "required": ["name", "mood"],
              "additionalProperties": false,
              "$defs": {
                "Tag": {"type": "object", "properties": {"label": {"type": "string"}}, "required": ["label"]}
              }
            }
            """##

        let schema = try JSONSchema.generationSchema(from: source)
        let encoded = try JSONValue(parsing: String(decoding: JSONEncoder().encode(schema), as: UTF8.self))

        #expect(
            encoded["x-order"]
                == .array(["name", "age", "score", "mood", "kind", "active", "tags", "either"].map(JSONValue.string))
        )
        #expect(encoded["required"]?.elements?.compactMap(\.string).sorted() == ["mood", "name"])
    }

    @Test(arguments: [
        (#"{"type": "string", "format": "email"}"#, "format"),
        (#"{"oneOf": [{"type": "string"}]}"#, "oneOf"),
        (#"{"enum": ["a", 1]}"#, "enum"),
        (#"{"const": 1}"#, "const"),
        (#"{"type": "integer", "minimum": 0.5}"#, "minimum"),
        (#"{"type": "array"}"#, "items"),
        (#"{"$ref": "https://example.com/schema"}"#, "local definitions"),
        (#"{"description": "no type"}"#, "type"),
        (#"{"type": "date"}"#, "date"),
        (#"{"enum": ["a", "b"], "pattern": "^a$"}"#, "pattern"),
        (#"{"enum": ["a"], "type": "integer"}"#, "type"),
        (#"{"type": "string", "minimum": 1}"#, "minimum"),
        (#"{"type": "string", "pattern": "["}"#, "pattern"),
        (#"{"type": "number", "minimum": "0"}"#, "minimum"),
        (#"{"type": ["string", "null"], "minItems": 1}"#, "minItems"),
        (##"{"$ref": "#/$defs/A", "maxLength": 3, "$defs": {"A": {"type": "string"}}}"##, "maxLength"),
        (#"{"type": "object", "properties": {}, "required": ["name"]}"#, "name"),
        ("true", "schema object"),
    ])
    func rejectsUnsupportedSchemas(source: String, mention: String) throws {
        let error = try #require(throws: JSONSchema.UnsupportedError.self) {
            try JSONSchema.generationSchema(from: source)
        }
        #expect(error.description.contains(mention))
    }

    @Test func translatesARegularExpression() throws {
        let schema = try ResponseConstraint.pattern("yes|no").generationSchema()
        let encoded = try JSONValue(parsing: String(decoding: JSONEncoder().encode(schema), as: UTF8.self))
        #expect(encoded["type"] == .string("string"))

        let error = try #require(throws: JSONSchema.UnsupportedError.self) {
            try ResponseConstraint.pattern("(").generationSchema()
        }
        #expect(error.description.contains("pattern"))
    }
}
