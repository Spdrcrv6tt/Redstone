import AVFoundation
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

    func testEmbedsOfSavedFilesAreDropped() {
        XCTAssertEqual(MarkdownBlocks.dropLocalImages("![drain grate](drain-grate-11.5in.png)"), "")
        XCTAssertEqual(MarkdownBlocks.dropLocalImages("Here it is: ![plot](out/plot.png) done"), "Here it is:  done")
        XCTAssertEqual(MarkdownBlocks.dropLocalImages("![photo](https://example.com/a.png)"), "![photo](https://example.com/a.png)")
        XCTAssertEqual(MarkdownBlocks.dropLocalImages("Use `![x](y.png)` in Markdown"), "Use `![x](y.png)` in Markdown")
        let blocks = MarkdownBlocks.split("Checks out.\n\n![grate](grate.png)\n\nOne note.").map(MarkdownBlocks.dropLocalImages).filter { !$0.isEmpty }
        XCTAssertEqual(blocks, ["Checks out.", "One note."])
    }

    func testSplitKeepsIndentedContinuation() {
        let blocks = MarkdownBlocks.split("- item\n\n  more of the item\n\nNext")
        XCTAssertEqual(blocks.count, 2)
    }

    func testCitationsBecomeSourceChips() {
        let sources = [Source(title: "A", url: "https://www.marktechpost.com/a", snippet: ""), Source(title: "B", url: "https://news.bbc.co.uk/b", snippet: "")]
        let out = MarkdownBlocks.linkCitations("Fast [1] and `[2]` and [link](x) and [9]. Both [1][2].", sources: sources)
        XCTAssertTrue(out.contains("marktechpost\u{00A0}](redstone-cite://1)"))
        XCTAssertTrue(out.contains("marktechpost +1\u{00A0}](redstone-cite://1)"), "a run of citations is one chip")
        XCTAssertTrue(out.contains("`[2]`"), "inline code is left alone")
        XCTAssertTrue(out.contains("[link](x)"))
        XCTAssertTrue(out.contains("and [link](x) and. Both"), "a number with no source is dropped, with its space")
        XCTAssertEqual(MarkdownBlocks.sourceName(sources[1]), "bbc")
    }

    func testCitationsWithoutSources() {
        XCTAssertEqual(MarkdownBlocks.linkCitations("Seen from orbit [2][5].", sources: []), "Seen from orbit.")
        XCTAssertEqual(MarkdownBlocks.linkCitations("Index arr[3] here.", sources: []), "Index arr[3] here.", "glued to a word: text")
        XCTAssertEqual(MarkdownBlocks.linkCitations("[1]: https://a.com", sources: []), "[1]: https://a.com", "a reference definition stays")
        XCTAssertEqual(MarkdownBlocks.linkCitations("Use `x[2]` and (see [4]).", sources: []), "Use `x[2]` and (see).")
        XCTAssertEqual(MarkdownBlocks.linkCitations("Cell m[2][3] is set.", sources: []), "Cell m[2][3] is set.", "a glued run stays whole")
        XCTAssertEqual(MarkdownBlocks.linkCitations("Try ``a [5]`` and ``b`c [6]``.", sources: []), "Try ``a [5]`` and ``b`c [6]``.", "double-backtick code is left alone")
        XCTAssertEqual(MarkdownBlocks.linkCitations("Index [0] stays.", sources: []), "Index [0] stays.")
        XCTAssertEqual(MarkdownBlocks.linkCitations("1. Run:\n   ```python\n   x = [3]", sources: []), "1. Run:\n   ```python\n   x = [3]", "an unclosed fence in a list stays code")
        XCTAssertEqual(MarkdownBlocks.linkCitations("Type `` then `arr[4]` [5].", sources: []), "Type `` then `arr[4]`.", "an unclosed `` is literal and doesn't pair later")
        XCTAssertEqual(MarkdownBlocks.dropUnsourced("Cell m[2][5] is set.", count: 3), "Cell m[2][5] is set.", "a glued run stays whole when its first index has a source")
    }

    func testCitationsSkipCodeSpans() {
        let sources = [Source(title: "A", url: "https://a.com/x", snippet: "")]
        let out = MarkdownBlocks.linkCitations("See ``x [1]`` and [1].", sources: sources)
        XCTAssertTrue(out.hasPrefix("See ``x [1]`` and [\u{00A0}a"), out)
        let five = (1...5).map { Source(title: "S\($0)", url: "https://s\($0).com/x", snippet: "") }
        let typed = MarkdownBlocks.linkCitations("Type `` then `arr[4]` [5].", sources: five)
        XCTAssertTrue(typed.hasPrefix("Type `` then `arr[4]` [\u{00A0}s5"), typed)
    }

    func testOpenMarkersCloseWhileStreaming() {
        XCTAssertEqual(MarkdownBlocks.closeOpenMarkers("1. **Measure fir"), "1. **Measure fir**")
        XCTAssertEqual(MarkdownBlocks.closeOpenMarkers("Use `Continuous"), "Use `Continuous`")
        XCTAssertEqual(MarkdownBlocks.closeOpenMarkers("Done **bold** here"), "Done **bold** here")
        XCTAssertEqual(MarkdownBlocks.closeOpenMarkers("Start **"), "Start ")
        XCTAssertEqual(MarkdownBlocks.closeOpenMarkers("```swift\nlet a = **b"), "```swift\nlet a = **b", "code is left alone")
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

/// The Live voice protocol (voice/PROTOCOL.md) as the phone speaks it.
final class LiveProtocolTests: XCTestCase {
    func testHelloCarriesSettingsAndVoice() throws {
        let settings = TurnSettings(model: "qwen4:35b-a3b-64k", think: .flag(false), searchMode: "auto", imageTool: true)
        let hello = LiveHello(conversationId: "0f8c2d1e-aaaa-bbbb-cccc-1234567890ab", settings: settings, voice: "alba")
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(hello)) as? [String: Any])
        XCTAssertEqual(json["t"] as? String, "hello")
        XCTAssertEqual(json["conversationId"] as? String, "0f8c2d1e-aaaa-bbbb-cccc-1234567890ab")
        XCTAssertEqual(json["voice"] as? String, "alba")
        let s = try XCTUnwrap(json["settings"] as? [String: Any])
        XCTAssertEqual(s["model"] as? String, "qwen4:35b-a3b-64k")
        XCTAssertEqual(s["think"] as? Bool, false)
        XCTAssertNil(s["temperature"], "unset settings are left out")
    }

    func testServerMessagesDecode() throws {
        func decode(_ json: String) throws -> LiveServerMessage {
            try JSONDecoder().decode(LiveServerMessage.self, from: Data(json.utf8))
        }
        let seg = try decode(#"{"t":"seg","seq":3,"text":"Hi there.","sampleRate":24000}"#)
        XCTAssertEqual(seg.t, "seg")
        XCTAssertEqual(seg.seq, 3)
        XCTAssertEqual(seg.sampleRate, 24_000)
        let turn = try decode(#"{"t":"turn","turnId":"t1","conversationId":"c1"}"#)
        XCTAssertEqual(turn.turnId, "t1")
        XCTAssertEqual(turn.conversationId, "c1")
        XCTAssertEqual(try decode(#"{"t":"state","s":"hearing"}"#).s, "hearing")
        XCTAssertEqual(try decode(#"{"t":"endpoint","p":0.97,"waitMs":820}"#).t, "endpoint")
        XCTAssertEqual(try decode(#"{"t":"error","message":"No."}"#).message, "No.")
    }

    func testCaptionDropsWordsFromTheLastMessage() {
        XCTAssertEqual(LivePartials.dropping("Hello there how", from: "Hello there, how are you"), "are you")
        XCTAssertEqual(LivePartials.dropping("", from: "What's your name?"), "What's your name?")
        XCTAssertEqual(LivePartials.dropping("Hello?", from: "hello what's your name"), "what's your name")
    }

    func testLoudness() {
        XCTAssertEqual(LiveSession.loudness(0), 0)
        XCTAssertEqual(LiveSession.loudness(1), 1)
        XCTAssertGreaterThan(LiveSession.loudness(0.05), LiveSession.loudness(0.005))
    }

    func testMicrophoneConvertsTo16kMono16Bit() throws {
        let inFormat = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1))
        let input = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: 4800))
        input.frameLength = 4800
        let samples = try XCTUnwrap(input.floatChannelData?[0])
        for i in 0..<4800 { samples[i] = 0.5 * sin(Float(i) * 2 * .pi * 440 / 48_000) }
        let converter = try XCTUnwrap(AVAudioConverter(from: inFormat, to: LiveAudio.wireFormat))
        let output = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: LiveAudio.wireFormat, frameCapacity: 1700))
        XCTAssertTrue(LiveAudio.convert(input, into: output, with: converter))
        XCTAssertGreaterThan(output.frameLength, 1000)
        XCTAssertLessThanOrEqual(output.frameLength, 1700)
        let peak = (0..<Int(output.frameLength)).map { abs(Int(output.int16ChannelData![0][$0])) }.max() ?? 0
        XCTAssertGreaterThan(peak, 8000, "the tone survives the conversion")
    }
}

final class ModelInfoTests: XCTestCase {
    func testOnlineModelShowsItsServiceAndName() throws {
        let json = #"{"name":"glm-5.4:bedrock","sizeBytes":0,"parameterSize":"","quantization":"","family":"glm","capabilities":["completion","tools","thinking","vision"],"contextLength":131072,"thinkLevels":["low","high","max"],"thinkDefault":"high","provider":"Amazon Bedrock"}"#
        let m = try JSONDecoder().decode(ModelInfo.self, from: Data(json.utf8))
        XCTAssertEqual(m.provider, "Amazon Bedrock")
        XCTAssertEqual(m.details, "Amazon Bedrock, 128K context, tools, images, reasoning")
        XCTAssertEqual(ModelNames.short(m), "GLM 5.4")
        XCTAssertEqual(ModelNames.short(name: "gemini-3.8-flash:vertex"), "Gemini 3.8 Flash")
        XCTAssertEqual(ModelNames.short(name: "gemini-3.5-flash-lite:vertex"), "Gemini 3.5 Flash Lite")
        XCTAssertEqual(ModelNames.short(name: "glm-5.3-flash:venice"), "GLM 5.3 Flash")
        XCTAssertEqual(ModelNames.short(name: "kimi-k3.1-pro:venice"), "Kimi K3.1 Pro")
        XCTAssertEqual(ModelNames.short(name: "venice-unrestricted-1.2:venice"), "Venice Unrestricted 1.2")
        let local = try JSONDecoder().decode(ModelInfo.self, from: Data(#"{"name":"qwen4:35b","parameterSize":"35B","quantization":"Q4_K_M","family":"qwen4","capabilities":["completion"],"contextLength":65536,"thinkLevels":[]}"#.utf8))
        XCTAssertNil(local.provider)
        XCTAssertEqual(local.details, "35B, Q4_K_M, 64K context")
    }

    func testGreetingFollowsTheTimeOfDay() {
        XCTAssertEqual(Greeting.text(hour: 9, firstName: "John"), "Good morning, John")
        XCTAssertEqual(Greeting.text(hour: 12, firstName: "John"), "Good afternoon, John")
        XCTAssertEqual(Greeting.text(hour: 18, firstName: nil), "Good evening")
        XCTAssertEqual(Greeting.text(hour: 2, firstName: " "), "Good evening")
    }
}
