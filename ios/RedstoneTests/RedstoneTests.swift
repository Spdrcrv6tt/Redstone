import XCTest
@testable import Redstone

final class TurnEventTests: XCTestCase {
    private func decode(_ json: String) throws -> TurnEvent {
        try JSONDecoder().decode(TurnEvent.self, from: Data(json.utf8))
    }

    private func empty() -> Message {
        Message(id: "a", role: "assistant", content: "", createdAt: 0)
    }

    func testDecodesContentAndUnknown() throws {
        if case .content(let d) = try decode(#"{"t":"content","d":"Hi"}"#) { XCTAssertEqual(d, "Hi") } else { XCTFail() }
        if case .other = try decode(#"{"t":"something_new","x":1}"#) {} else { XCTFail("unknown kinds must not throw") }
    }

    func testThinkLevelDecodesBoolAndString() throws {
        let levels = try JSONDecoder().decode([ThinkLevel].self, from: Data(#"[false, "high", true]"#.utf8))
        XCTAssertEqual(levels, [.flag(false), .named("high"), .flag(true)])
        XCTAssertEqual(levels[1].label, "High")
        let back = String(data: try JSONEncoder().encode(levels), encoding: .utf8)
        XCTAssertEqual(back, #"[false,"high",true]"#)
    }

    func testReducerBuildsAReply() throws {
        var m = empty()
        for json in [
            #"{"t":"thinking","d":"Let me check."}"#,
            #"{"t":"tool_start","id":"t1","name":"web_search","label":"ollama release"}"#,
            #"{"t":"tool_end","id":"t1","ok":true,"offset":0,"sources":[{"title":"Notes","url":"https://example.com/a","snippet":"x"}]}"#,
            #"{"t":"content","d":"Version 0.40.21 [1]."}"#,
            #"{"t":"image_job","id":"g1","spec":{"prompt":"a lighthouse","aspect":"square","quality":"fast"}}"#,
            #"{"t":"image_progress","id":"g1","step":3,"total":9}"#,
            #"{"t":"image_done","id":"g1","url":"/api/comfy-output?filename=x.png","width":2048,"height":2048,"seed":7,"seconds":51}"#,
            #"{"t":"done","stats":{"promptTokens":100,"tokensPerSecond":140}}"#,
        ] {
            TurnReducer.apply(try decode(json), to: &m, now: 1000)
        }
        XCTAssertEqual(m.thinking, "Let me check.")
        XCTAssertEqual(m.content, "Version 0.40.21 [1].")
        XCTAssertEqual(m.tools?.first?.status, "done")
        XCTAssertEqual(m.citationSources.map(\.url), ["https://example.com/a"])
        XCTAssertEqual(m.images?.first?.status, "done")
        XCTAssertEqual(m.images?.first?.width, 2048)
        XCTAssertEqual(m.stats?.promptTokens, 100)
    }

    func testStoppedMarksRunningWorkStopped() throws {
        var m = empty()
        TurnReducer.apply(try decode(#"{"t":"tool_start","id":"t1","name":"web_search","label":"q"}"#), to: &m)
        TurnReducer.apply(try decode(#"{"t":"stopped"}"#), to: &m)
        XCTAssertEqual(m.stopped, true)
        XCTAssertEqual(m.tools?.first?.status, "error")
    }

    func testCitationOrderFollowsOffsets() {
        var m = empty()
        m.tools = [
            ToolEvent(id: "b", name: "web_search", label: "second", status: "done", sources: [Source(title: "C", url: "c", snippet: "")], offset: 2),
            ToolEvent(id: "a", name: "web_search", label: "first", status: "done", sources: [Source(title: "A", url: "a", snippet: ""), Source(title: "B", url: "b", snippet: "")], offset: 0),
        ]
        XCTAssertEqual(m.citationSources.map(\.title), ["A", "B", "C"])
    }
}

final class MarkdownTests: XCTestCase {
    func testSplitKeepsFencesWhole() {
        let text = "Intro\n\n```swift\nlet a = 1\n\nlet b = 2\n```\n\nOutro"
        let blocks = MarkdownBlocks.split(text)
        XCTAssertEqual(blocks.count, 3)
        XCTAssertTrue(blocks[1].contains("let b = 2"))
    }

    func testSplitKeepsIndentedContinuation() {
        let blocks = MarkdownBlocks.split("- item\n\n  more of the item\n\nNext")
        XCTAssertEqual(blocks.count, 2)
    }

    func testCitationsBecomeLinks() {
        let out = MarkdownBlocks.linkCitations("Fast [1] and `[2]` and [link](x) and [9]", count: 2)
        XCTAssertTrue(out.contains("(redstone-cite://1)"))
        XCTAssertTrue(out.contains("`[2]`"), "inline code is left alone")
        XCTAssertTrue(out.contains("[link](x)"))
        XCTAssertTrue(out.contains("[9]"), "out-of-range numbers stay text")
    }

    func testFenceParsing() {
        XCTAssertEqual(Fence(info: "ts src/lib/a.ts", code: "").lang, "typescript")
        XCTAssertEqual(Fence(info: "ts src/lib/a.ts", code: "").path, "src/lib/a.ts")
        XCTAssertEqual(Fence(info: "tsx:src/App.tsx", code: "").path, "src/App.tsx")
        XCTAssertEqual(Fence(info: "python title=app.py", code: "").path, "app.py")
        XCTAssertEqual(Fence(info: "go", code: "// file: main.go\npackage main").path, "main.go")
        XCTAssertNil(Fence(info: "bash", code: "echo hi").path)
    }

    func testHighlighterKeepsText() {
        let code = "let x = \"hi\" // note\nfunc f() { return 42 }"
        let out = SyntaxHighlighter.highlight(code, language: "swift")
        XCTAssertEqual(String(out.characters), code)
    }

    func testSpeakerSkipsCode() {
        let plain = Speaker.plain("Read **this** [1].\n```js\nconsole.log(1)\n```\nDone")
        XCTAssertFalse(plain.contains("console"))
        XCTAssertTrue(plain.contains("Read this"))
    }
}
