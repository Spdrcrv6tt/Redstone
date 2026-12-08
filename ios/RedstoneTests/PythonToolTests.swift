import XCTest
@testable import Redstone

/// run_python in chat: the script arrives with tool_start and the sandbox's result with tool_end.
final class PythonToolTests: XCTestCase {
    private func decode(_ json: String) throws -> TurnEvent {
        try JSONDecoder().decode(TurnEvent.self, from: Data(json.utf8))
    }

    func testRunPythonEventsBuildTheToolRow() throws {
        var m = Message(id: "a", role: "assistant", content: "", createdAt: 0)
        TurnReducer.apply(try decode(#"{"t":"tool_start","id":"t1","name":"run_python","label":"print(2 + 2)","code":"print(2 + 2)"}"#), to: &m)
        XCTAssertEqual(m.tools?.first?.code, "print(2 + 2)", "the script shows as soon as it starts")
        XCTAssertEqual(m.tools?.first?.status, "running")
        TurnReducer.apply(try decode(#"{"t":"tool_end","id":"t1","ok":true,"run":{"stdout":"4\n","stderr":"","exit_code":0,"timed_out":false,"truncated":false,"ms":101}}"#), to: &m)
        let run = try XCTUnwrap(m.tools?.first?.run)
        XCTAssertEqual(run.stdout, "4\n")
        XCTAssertEqual(run.exitCode, 0)
        XCTAssertFalse(run.timedOut)
        XCTAssertEqual(m.tools?.first?.status, "done")
    }

    func testTimeoutAndSavedMessagesDecode() throws {
        let saved = #"{"id":"b","role":"assistant","content":"","createdAt":0,"tools":[{"id":"t2","name":"run_python","label":"while True: pass","status":"done","code":"while True: pass","run":{"stdout":"","stderr":"","exit_code":9,"timed_out":true,"truncated":false,"ms":9504}}]}"#
        let m = try JSONDecoder().decode(Message.self, from: Data(saved.utf8))
        XCTAssertEqual(m.tools?.first?.run?.timedOut, true)
        XCTAssertEqual(m.tools?.first?.run?.exitCode, 9)
    }

    func testSavedFilesDecodeAndTheLatestOfEachNameShows() throws {
        let first = #"{"stdout":"","stderr":"","exit_code":0,"timed_out":false,"truncated":false,"ms":900,"files":[{"id":"f1","name":"plate.png","mimeType":"image/png","size":1000,"kind":"image","width":800,"height":600},{"id":"f2","name":"plate.dxf","mimeType":"application/octet-stream","size":2000,"kind":"file"}]}"#
        let second = #"{"stdout":"","stderr":"","exit_code":0,"timed_out":false,"truncated":false,"ms":950,"files":[{"id":"f3","name":"plate.png","mimeType":"image/png","size":1100,"kind":"image","width":800,"height":600}]}"#
        let saved = #"{"id":"c","role":"assistant","content":"","createdAt":0,"tools":[{"id":"t3","name":"run_python","label":"","status":"done","run":\#(first)},{"id":"t4","name":"run_python","label":"","status":"done","run":\#(second)}]}"#
        let m = try JSONDecoder().decode(Message.self, from: Data(saved.utf8))
        let files = m.runFiles
        XCTAssertEqual(files.map(\.id), ["f2", "f3"], "the fixed drawing replaces the first; the DXF stays")
        XCTAssertEqual(files.last?.isPicture, true)
        XCTAssertEqual(files.first?.downloadPath, "api/attachments/f2?download=1")
        XCTAssertEqual(files.last?.width, 800)
    }

    func testTurnSettingsSendThePythonSwitch() throws {
        var s = TurnSettings(model: "qwen4:35b-a3b-64k", searchMode: "auto", imageTool: true)
        XCTAssertTrue(s.pythonTool, "on unless turned off")
        s.pythonTool = false
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as? [String: Any])
        XCTAssertEqual(json["pythonTool"] as? Bool, false)
    }
}
