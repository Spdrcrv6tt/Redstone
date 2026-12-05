import XCTest

/// Walks the app in demo mode (canned data, no server) and keeps screenshots for review.
final class ScreenshotTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = true
        app = XCUIApplication()
        app.launchArguments = ["-demo"]
        app.launch()
    }

    private func snap(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func openChat(_ title: String) {
        let menu = app.buttons["Chats"]
        if menu.waitForExistence(timeout: 5) { menu.tap() }
        let row = app.buttons[title]
        if row.waitForExistence(timeout: 5) { row.tap() }
        sleep(1)
    }

    func testTour() {
        XCTAssertTrue(app.textFields["Message"].waitForExistence(timeout: 10))
        sleep(2)
        snap("01-home")

        // The + sheet.
        let plus = app.buttons["Add and tools"]
        if plus.waitForExistence(timeout: 5) {
            plus.tap()
            sleep(1)
            snap("02-tools-sheet")
            app.swipeDown(velocity: .fast)
            sleep(1)
        }

        // The chat drawer.
        if app.buttons["Chats"].waitForExistence(timeout: 5) {
            app.buttons["Chats"].tap()
            sleep(1)
            snap("03-drawer")
            if app.buttons["Typed debounce with flush"].waitForExistence(timeout: 5) {
                app.buttons["Typed debounce with flush"].tap()
            }
        }
        XCTAssertTrue(app.staticTexts["TypeScript"].waitForExistence(timeout: 5), "code blocks must render with their header")
        snap("04-code-reply")

        // Sources and citations.
        openChat("What's new in Ollama")
        let tool = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Searched for'")).firstMatch
        if tool.waitForExistence(timeout: 5) { tool.tap() }
        snap("05-sources")

        // Send a message and watch it stream.
        let field = app.textFields["Message"]
        if field.waitForExistence(timeout: 5) {
            field.tap()
            field.typeText("How do I time a function?")
            sleep(1)
            snap("06-typing")
            app.buttons["Send"].tap()
            sleep(1)
            snap("07-streaming")
            sleep(3)
            snap("08-reply")
        }

        // Generated image.
        openChat("Lighthouse at dusk")
        snap("09-image")

        // Dark appearance: home, a code reply, the image.
        XCUIDevice.shared.appearance = .dark
        let newChat = app.buttons["toolbar.newChat"]
        if newChat.waitForExistence(timeout: 5) { newChat.tap() }
        sleep(2)
        snap("11-dark-home")
        openChat("Typed debounce with flush")
        snap("12-dark-code")
        openChat("What's new in Ollama")
        snap("13-dark-sources")
        XCUIDevice.shared.appearance = .light

        // Model dropdown.
        let model = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Model:'")).firstMatch
        if model.waitForExistence(timeout: 5) {
            model.tap()
            sleep(1)
            snap("10-model-menu")
        }
    }
}
