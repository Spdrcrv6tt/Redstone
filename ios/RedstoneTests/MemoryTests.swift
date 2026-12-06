import XCTest
@testable import Redstone

/// Saved memory in chat: remember, update_memory and forget arrive as tool events with a `memory` change.
final class MemoryTests: XCTestCase {
    private func decode(_ json: String) throws -> TurnEvent {
        try JSONDecoder().decode(TurnEvent.self, from: Data(json.utf8))
    }

    func testRememberEventsBuildTheMemoryRow() throws {
        var m = Message(id: "a", role: "assistant", content: "", createdAt: 0)
        TurnReducer.apply(try decode(#"{"t":"tool_start","id":"t1","name":"remember","label":"Sam is vegetarian."}"#), to: &m)
        XCTAssertEqual(m.tools?.first?.status, "running")
        XCTAssertTrue(m.tools?.first?.isMemory == true)
        TurnReducer.apply(try decode(#"{"t":"tool_end","id":"t1","ok":true,"memory":{"action":"saved","id":4,"text":"Sam is vegetarian."}}"#), to: &m)
        XCTAssertEqual(m.tools?.first?.status, "done")
        XCTAssertEqual(m.tools?.first?.memory, MemoryChange(action: "saved", id: 4, text: "Sam is vegetarian."))
    }

    func testSavedMessagesAndMemoryListDecode() throws {
        let saved = #"{"id":"b","role":"assistant","content":"Done.","createdAt":0,"tools":[{"id":"t2","name":"forget","label":"Sam drives a Civic.","status":"done","memory":{"action":"forgot","id":2,"text":"Sam drives a Civic."}}]}"#
        let m = try JSONDecoder().decode(Message.self, from: Data(saved.utf8))
        XCTAssertEqual(m.tools?.first?.memory?.action, "forgot")
        let list = #"[{"id":1,"text":"Sam prefers metric units.","source":"user","createdAt":1796519419776,"updatedAt":1796519419776}]"#
        let entries = try JSONDecoder().decode([MemoryEntry].self, from: Data(list.utf8))
        XCTAssertEqual(entries.first?.source, "user")
    }

    func testTurnSettingsSendTheMemorySwitch() throws {
        var s = TurnSettings(model: "qwen4:35b-a3b-64k", searchMode: "auto", imageTool: true)
        XCTAssertTrue(s.memory, "on unless turned off")
        s.memory = false
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as? [String: Any])
        XCTAssertEqual(json["memory"] as? Bool, false)
    }
}
