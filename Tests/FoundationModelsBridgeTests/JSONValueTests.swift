import Testing

@testable import FoundationModelsBridge

struct JSONValueTests {
    @Test func keepsKeysInSourceOrder() throws {
        let value = try JSONValue(parsing: #"{"zeta": 1, "alpha": {"q": true, "b": null}, "mid": [1.5, "x"]}"#)

        #expect(value.members?.map(\.key) == ["zeta", "alpha", "mid"])
        #expect(value["alpha"]?.members?.map(\.key) == ["q", "b"])
        #expect(value["mid"] == .array([.number(1.5), .string("x")]))
    }

    @Test func decodesEscapes() throws {
        let value = try JSONValue(parsing: #"{"a\"b": "line\nbreak é 😀 \\"}"#)

        #expect(value == .object([(#"a"b"#, .string("line\nbreak é 😀 \\"))]))
    }

    @Test func parsesScalarsAndEmptyContainers() throws {
        #expect(try JSONValue(parsing: " -2.5e3 ") == .number(-2500))
        #expect(try JSONValue(parsing: "false") == .bool(false))
        #expect(try JSONValue(parsing: "[{}, []]") == .array([.object([]), .array([])]))
    }

    @Test(arguments: ["", "{", #"{"a":}"#, "[1,]", "nul"])
    func rejectsInvalidJSON(_ text: String) {
        #expect(throws: (any Error).self) { try JSONValue(parsing: text) }
    }
}
