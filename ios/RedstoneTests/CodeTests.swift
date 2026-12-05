import XCTest
@testable import Redstone

/// Redstone Code: the event stream (agent/API.md) as the phone reads it.
final class CodeEventTests: XCTestCase {
    private let stream = #"""
    {"t":"user","text":"Fix the tests","seq":0,"at":1000}
    {"t":"status","status":"running","seq":1,"at":1001}
    {"t":"delta","kind":"thinking","d":"Run them first.","at":1002}
    {"t":"delta","kind":"text","d":"I'll ","at":1003}

    {"t":"delta","kind":"text","d":"run them.","at":1004}
    {"t":"assistant","text":"I'll run them.","thinking":"Run them first.","ms":3100,"tokens":12,"tps":120.5,"seq":2,"at":1005}
    {"t":"tool","id":"a1","name":"bash","args":{"command":"npm test","timeout_seconds":60},"seq":3,"at":1006}
    {"t":"tool_result","id":"a1","name":"bash","ok":false,"output":"1 failed","meta":{"exitCode":1,"seconds":2.5,"cwd":"D:\\app"},"seq":4,"at":1007}
    {"t":"todo","items":[{"content":"Fix it","status":"in_progress"},{"content":"Test it","status":"pending"}],"seq":5,"at":1008}
    {"t":"error","message":"Stopped.","seq":6,"at":1009}
    {"t":"compacted","summary":"Earlier: ran the tests.","seq":7,"at":1010}
    {"t":"ping","at":1011}
    {"t":"something_new","x":[1,2],"seq":8,"at":1012}
    this line is not JSON
    {"t":"status","status":"idle","seq":9,"at":1013}
    """#

    func testDecodesEveryKindAndSkipsBadLines() throws {
        let events = CodeNDJSON.decode(chunk: stream)
        XCTAssertEqual(events.count, 14, "blank and non-JSON lines are skipped, unknown kinds are kept as .other")
        XCTAssertEqual(events[0].kind, .user(text: "Fix the tests"))
        XCTAssertEqual(events[0].seq, 0)
        XCTAssertEqual(events[1].kind, .status(running: true))
        XCTAssertEqual(events[2].kind, .delta(thinking: true, text: "Run them first."))
        XCTAssertNil(events[2].seq, "deltas are live only")
        XCTAssertEqual(events[3].kind, .delta(thinking: false, text: "I'll "))
        XCTAssertEqual(events[5].kind, .assistant(text: "I'll run them.", thinking: "Run them first.", ms: 3100, tokens: 12, tps: 120.5))
        guard case let .tool(id, name, args) = events[6].kind else { return XCTFail("tool") }
        XCTAssertEqual(id, "a1")
        XCTAssertEqual(name, "bash")
        XCTAssertEqual(args["command"]?.string, "npm test")
        XCTAssertEqual(args["timeout_seconds"]?.int, 60)
        guard case let .toolResult(_, _, ok, output, meta) = events[7].kind else { return XCTFail("tool_result") }
        XCTAssertFalse(ok)
        XCTAssertEqual(output, "1 failed")
        XCTAssertEqual(meta?["exitCode"]?.int, 1)
        XCTAssertEqual(meta?["cwd"]?.string, #"D:\app"#)
        XCTAssertEqual(events[8].kind, .todo([CodeTodo(content: "Fix it", status: "in_progress"), CodeTodo(content: "Test it", status: "pending")]))
        XCTAssertEqual(events[9].kind, .error("Stopped."))
        XCTAssertEqual(events[10].kind, .compacted(summary: "Earlier: ran the tests."))
        XCTAssertEqual(events[11].kind, .ping)
        XCTAssertEqual(events[12].kind, .other)
        XCTAssertEqual(events[13].kind, .status(running: false))
    }

    func testMissingFieldsDoNotFailTheLine() {
        XCTAssertEqual(CodeNDJSON.decode(line: #"{"t":"tool","id":"x","seq":3}"#)?.kind, .tool(id: "x", name: "", args: [:]))
        XCTAssertEqual(CodeNDJSON.decode(line: #"{"t":"assistant","seq":4}"#)?.kind, .assistant(text: "", thinking: nil, ms: 0, tokens: nil, tps: nil))
        XCTAssertNil(CodeNDJSON.decode(line: "   "))
        XCTAssertNil(CodeNDJSON.decode(line: #"{"no":"kind"}"#))
    }

    func testMetaDecodes() throws {
        let json = #"{"id":"s1","title":"Fix","cwd":"D:\\app","startCwd":"C:\\Users\\J","model":"qwen4","think":false,"mode":"auto","createdAt":1,"updatedAt":2,"status":"running","todos":[],"promptTokens":900}"#
        let meta = try JSONDecoder().decode(CodeMeta.self, from: Data(json.utf8))
        XCTAssertTrue(meta.running)
        XCTAssertEqual(meta.think, .flag(false))
        XCTAssertEqual(meta.cwd, #"D:\app"#)
        XCTAssertEqual(meta.promptTokens, 900)
    }
}

final class CodeTimelineTests: XCTestCase {
    private func events(_ ndjson: String) -> [CodeEvent] { CodeNDJSON.decode(chunk: ndjson) }

    func testDeltasAreReplacedByTheSavedReply() {
        var t = CodeTimeline()
        for e in events(#"""
        {"t":"user","text":"Hi","seq":0,"at":1}
        {"t":"status","status":"running","seq":1,"at":2}
        {"t":"delta","kind":"thinking","d":"Hmm.","at":3}
        {"t":"delta","kind":"text","d":"Hel","at":3}
        {"t":"delta","kind":"text","d":"lo","at":3}
        """#) { t.apply(e) }
        XCTAssertEqual(t.partialText, "Hello")
        XCTAssertEqual(t.partialThinking, "Hmm.")
        XCTAssertEqual(t.items.count, 1)
        XCTAssertTrue(t.running)

        t.apply(CodeNDJSON.decode(line: #"{"t":"assistant","text":"Hello there.","thinking":"Hmm.","ms":900,"seq":2,"at":4}"#)!)
        XCTAssertEqual(t.partialText, "")
        XCTAssertEqual(t.partialThinking, "")
        XCTAssertEqual(t.items.map(\.content), [.user("Hi"), .reply(text: "Hello there.", thinking: "Hmm.", ms: 900)])
        XCTAssertEqual(t.nextSeq, 3)
    }

    func testToolAndResultAreOneRow() {
        let t = CodeTimeline(events: events(#"""
        {"t":"status","status":"running","seq":0,"at":1}
        {"t":"assistant","text":"","ms":500,"seq":1,"at":2}
        {"t":"tool","id":"k1","name":"bash","args":{"command":"cd src && ls"},"seq":2,"at":3}
        """#))
        XCTAssertEqual(t.items.count, 1, "a step that only calls tools adds no reply row")
        XCTAssertEqual(t.runningTool?.id, "k1")

        var done = t
        done.apply(CodeNDJSON.decode(line: #"{"t":"tool_result","id":"k1","name":"bash","ok":true,"output":"a.ts","meta":{"exitCode":0,"cwd":"D:\\app\\src"},"seq":3,"at":4}"#)!)
        XCTAssertEqual(done.items.count, 1)
        guard case .tool(let call) = done.items[0].content else { return XCTFail() }
        XCTAssertEqual(call.result?.ok, true)
        XCTAssertEqual(call.result?.output, "a.ts")
        XCTAssertNil(done.runningTool)
        XCTAssertEqual(done.cwd, #"D:\app\src"#, "the header follows cd through shell results")
    }

    func testReconnectOverlapIsIgnored() {
        var t = CodeTimeline(events: events(#"""
        {"t":"user","text":"One","seq":0,"at":1}
        {"t":"user","text":"Two","seq":1,"at":2}
        """#))
        XCTAssertFalse(t.apply(CodeNDJSON.decode(line: #"{"t":"user","text":"One","seq":0,"at":1}"#)!))
        XCTAssertTrue(t.apply(CodeNDJSON.decode(line: #"{"t":"user","text":"Three","seq":2,"at":3}"#)!))
        XCTAssertEqual(t.items.count, 3)
        XCTAssertEqual(t.nextSeq, 3)
    }

    func testAttachMidReplyStartsThePartialOver() {
        var t = CodeTimeline()
        t.apply(CodeEvent(seq: nil, kind: .delta(thinking: false, text: "Half a rep")))
        // The connection drops; the server sends the whole partial again as one delta.
        t.resetPartial()
        t.apply(CodeEvent(seq: nil, kind: .delta(thinking: false, text: "Half a reply so far")))
        XCTAssertEqual(t.partialText, "Half a reply so far")
    }

    func testTodosNoticesAndStop() {
        let t = CodeTimeline(events: events(#"""
        {"t":"todo","items":[{"content":"A","status":"completed"},{"content":"B","status":"pending"}],"seq":0,"at":1}
        {"t":"error","message":"Ollama answered 500","seq":1,"at":2}
        {"t":"error","message":"Stopped.","seq":2,"at":3}
        {"t":"compacted","summary":"Short version.","seq":3,"at":4}
        """#))
        XCTAssertTrue(t.hasOpenTodos)
        XCTAssertEqual(t.items.map(\.content), [.error("Ollama answered 500"), .stopped, .compacted("Short version.")])
    }
}

final class LineDiffTests: XCTestCase {
    func testChangedLine() {
        let d = LineDiff.diff(old: "a\nb\nc", new: "a\nB\nc")
        XCTAssertEqual(d.map(\.kind), [.same, .removed, .added, .same])
        XCTAssertEqual(d.map(\.text), ["a", "b", "B", "c"])
        XCTAssertEqual(d[1].oldLine, 2)
        XCTAssertNil(d[1].newLine)
        XCTAssertEqual(d[2].newLine, 2)
        XCTAssertEqual(d[3].oldLine, 3)
        XCTAssertEqual(d[3].newLine, 3)
        XCTAssertEqual(LineDiff.counts(d).added, 1)
        XCTAssertEqual(LineDiff.counts(d).removed, 1)
    }

    func testEditNumbersFromItsLine() {
        let d = LineDiff.diff(old: "  const rows = text.split(\"\\n\");", new: "  // Windows too.\n  const rows = text.split(/\\r?\\n/);", startLine: 13)
        XCTAssertEqual(d.map(\.kind), [.removed, .added, .added])
        XCTAssertEqual(d[0].oldLine, 13)
        XCTAssertEqual(d[1].newLine, 13)
        XCTAssertEqual(d[2].newLine, 14)
    }

    func testInsertKeepsCommonLines() {
        let d = LineDiff.diff(old: "x\ny\nz", new: "x\nnew\ny\nz", startLine: 40)
        XCTAssertEqual(d.map(\.kind), [.same, .added, .same, .same])
        XCTAssertEqual(d[2].oldLine, 41)
        XCTAssertEqual(d[2].newLine, 42)
    }

    func testNewFileIsAllAdded() {
        let d = LineDiff.diff(old: "", new: "one\ntwo\n")
        XCTAssertEqual(d.map(\.kind), [.added, .added], "a trailing newline is not an extra empty line")
        XCTAssertEqual(LineDiff.lines("a\r\nb\r\n"), ["a", "b"], "Windows line endings")
        XCTAssertEqual(LineDiff.lines(""), [])
    }

    func testMovedBlockStaysMinimal() {
        let old = (1...6).map { "line \($0)" }.joined(separator: "\n")
        let new = ["line 1", "line 4", "line 2", "line 3", "line 5", "line 6"].joined(separator: "\n")
        let d = LineDiff.diff(old: old, new: new)
        let c = LineDiff.counts(d)
        XCTAssertEqual(c.added, 1)
        XCTAssertEqual(c.removed, 1)
    }

    func testFoldKeepsContextAroundChanges() {
        let old = (1...20).map { "l\($0)" }.joined(separator: "\n")
        let new = old.replacingOccurrences(of: "l10\n", with: "L10\n")
        let rows = LineDiff.fold(LineDiff.diff(old: old, new: new), context: 2)
        // 7 skipped, l8 l9, -l10 +L10, l11 l12, 8 skipped
        XCTAssertEqual(rows.count, 8)
        XCTAssertEqual(rows.first, .skipped(7))
        XCTAssertEqual(rows.last, .skipped(8))
        XCTAssertEqual(LineDiff.fold(LineDiff.diff(old: "a\nb", new: "a\nb")), [.skipped(2)])
    }

    func testHugeInputFallsBackToReplace() {
        let old = (0..<1500).map { "a\($0)" }.joined(separator: "\n")
        let new = (0..<1500).map { "b\($0)" }.joined(separator: "\n")
        let d = LineDiff.diff(old: old, new: new)
        XCTAssertEqual(d.count, 3000)
        XCTAssertEqual(d.first?.kind, .removed)
        XCTAssertEqual(d.last?.kind, .added)
    }
}

final class CodeAccessTests: XCTestCase {
    private func judge(_ status: Int, _ type: String?, _ body: String = "") -> CodeResponse.Verdict {
        CodeResponse.judge(status: status, contentType: type, body: Data(body.utf8))
    }

    func testCloudflareAnswersMeanSignIn() {
        XCTAssertEqual(judge(302, "text/html"), .signIn)
        XCTAssertEqual(judge(200, "text/html; charset=utf-8", "<html>Sign in</html>"), .signIn)
        XCTAssertEqual(judge(403, "text/html"), .signIn)
        XCTAssertEqual(judge(401, "application/json", #"{"error":"Sign in through Cloudflare Access first."}"#), .signIn)
        XCTAssertEqual(judge(200, "application/json"), .ok)
        XCTAssertEqual(judge(200, "application/x-ndjson; charset=utf-8"), .ok)
        XCTAssertEqual(judge(401, "application/json", #"{"error":"Unauthorized"}"#), .signedOut, "the Redstone login itself")
        XCTAssertEqual(judge(503, "application/json", #"{"error":"Redstone Code isn't running on the PC."}"#), .failed("Redstone Code isn't running on the PC."))
        XCTAssertEqual(judge(502, "text/html"), .failed("Couldn't reach Redstone Code (502)."))
        XCTAssertEqual(judge(404, "text/html; charset=utf-8", "<html>404</html>"),
                       .failed("This Redstone server doesn't have Redstone Code yet. It needs the latest server update."),
                       "an older server, not a sign-in: no sign-in loop")
        XCTAssertEqual(judge(405, nil), .failed("This needs the latest Redstone server update."), "an action the server doesn't have yet")
    }

    func testCookieMustBeForTheServerHost() {
        XCTAssertTrue(CodeResponse.cookieDomain("redstone.example.com", matches: "redstone.example.com"))
        XCTAssertTrue(CodeResponse.cookieDomain(".example.com", matches: "redstone.example.com"))
        XCTAssertFalse(CodeResponse.cookieDomain("team.cloudflareaccess.com", matches: "redstone.example.com"))
        XCTAssertFalse(CodeResponse.cookieDomain("example.com", matches: "notexample.com"))
        XCTAssertFalse(CodeResponse.cookieDomain("", matches: "redstone.example.com"))
    }

    func testAccessTokenOnlyGoesToTheServer() {
        let api = LiveCodeAPI(baseURL: URL(string: "https://redstone.example.com")!, token: "t")
        let saved = api.hasAccessToken
        api.setAccessToken("cf-token")
        defer { if !saved { api.setAccessToken(nil) } }
        let own = api.request("api/code/sessions")
        XCTAssertEqual(own.value(forHTTPHeaderField: "cf-access-token"), "cf-token")
        XCTAssertEqual(own.value(forHTTPHeaderField: "Authorization"), "Bearer t")
        XCTAssertEqual(own.url?.absoluteString, "https://redstone.example.com/api/code/sessions")
        let other = api.request("https://elsewhere.example.org/api/code/sessions")
        XCTAssertNil(other.value(forHTTPHeaderField: "cf-access-token"))
    }

    func testPathsAndSummaries() {
        XCTAssertEqual(CodePaths.fileName(#"D:\app\src\main.ts"#), "main.ts")
        XCTAssertEqual(CodePaths.fileName("src/lib/a.ts"), "a.ts")
        XCTAssertEqual(CodePaths.display(#"C:\Users\John\Scripts"#, home: #"C:\Users\John"#), #"~\Scripts"#)
        XCTAssertEqual(CodePaths.display(#"C:\Users\John"#, home: #"C:\Users\John"#), "~")
        XCTAssertEqual(CodePaths.display(#"C:\Users\Johnny"#, home: #"C:\Users\John"#), #"C:\Users\Johnny"#)

        let bash = CodeToolCall(id: "1", name: "bash", args: ["command": .string("npm test\necho done")])
        XCTAssertEqual(CodeToolSummary(bash, running: true).text, "Running npm test")
        var edit = CodeToolCall(id: "2", name: "edit", args: ["path": .string(#"src\importer.ts"#)])
        edit.result = .init(ok: true, output: "", meta: ["path": .string(#"D:\app\src\importer.ts"#), "old": .string("a"), "new": .string("b"), "line": .number(7)])
        XCTAssertEqual(CodeToolSummary(edit, running: false).text, "Edited importer.ts")
        XCTAssertEqual(CodeDiffSource(edit)?.start, 7)
        let grep = CodeToolCall(id: "3", name: "grep", args: ["pattern": .string("split\\(")])
        XCTAssertEqual(CodeToolSummary(grep, running: false).text, "Searched for split\\(")
    }
}

/// Code works like the chats: a new session is an empty window whose first message creates it on the PC.
@MainActor
final class CodeStoreFlowTests: XCTestCase {
    func testNewSessionWindowStartsRenamesAndDeletes() async throws {
        let store = CodeStore(api: DemoCodeAPI())
        await store.refresh()
        let before = store.sessions.count
        XCTAssertGreaterThan(before, 0, "the demo has sessions to list in the drawer")

        store.newSession()
        XCTAssertNil(store.openId, "a new session window has nothing open")
        await store.start("Tidy up the build script")
        let id = try XCTUnwrap(store.openId, "the first message creates the session and opens it")
        XCTAssertEqual(store.sessions.count, before + 1)
        XCTAssertNil(store.starting)

        store.rename(id, to: "Build script cleanup")
        XCTAssertEqual(store.sessions.first { $0.id == id }?.title, "Build script cleanup")

        store.delete(id)
        XCTAssertNil(store.openId, "deleting the open session goes back to a new session window")
        XCTAssertFalse(store.sessions.contains { $0.id == id })
        try await Task.sleep(for: .milliseconds(200))
        await store.refresh()
        XCTAssertFalse(store.sessions.contains { $0.id == id }, "it's gone from the PC too")
    }

    func testRecentFoldersForTheFolderMenu() async {
        let store = CodeStore(api: DemoCodeAPI())
        await store.refresh()
        let folders = store.recentFolders
        XCTAssertFalse(folders.isEmpty)
        XCTAssertEqual(Set(folders.map { $0.lowercased() }).count, folders.count, "no folder twice")
    }
}
