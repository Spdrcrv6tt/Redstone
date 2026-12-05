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

    func testTour() {
        XCTAssertTrue(app.textFields["Message"].waitForExistence(timeout: 10))
        snap("01-new-chat")

        // Open the chat list and the code conversation.
        if app.navigationBars.buttons["Chats"].exists { app.navigationBars.buttons["Chats"].tap() }
        else if app.buttons["BackButton"].exists { app.buttons["BackButton"].tap() }
        let codeChat = app.staticTexts["Typed debounce with flush"]
        if codeChat.waitForExistence(timeout: 5) {
            snap("02-chat-list")
            codeChat.tap()
        }
        XCTAssertTrue(app.staticTexts["TypeScript"].waitForExistence(timeout: 5), "code blocks must render with their header")
        snap("03-code-reply")

        // Sources and citations.
        if app.navigationBars.buttons["Chats"].exists { app.navigationBars.buttons["Chats"].tap() }
        let searchChat = app.staticTexts["What's new in Ollama"]
        if searchChat.waitForExistence(timeout: 5) {
            searchChat.tap()
            let tool = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Searched for'")).firstMatch
            if tool.waitForExistence(timeout: 5) { tool.tap() }
            snap("04-sources")
        }

        // Send a message and watch it stream.
        let field = app.textFields["Message"]
        if field.waitForExistence(timeout: 5) {
            field.tap()
            field.typeText("How do I time a function?")
            app.buttons["Send"].tap()
            sleep(1)
            snap("05-streaming")
            sleep(3)
            snap("06-reply")
        }

        // Generated image.
        if app.navigationBars.buttons["Chats"].exists { app.navigationBars.buttons["Chats"].tap() }
        let imageChat = app.staticTexts["Lighthouse at dusk"]
        if imageChat.waitForExistence(timeout: 5) {
            imageChat.tap()
            sleep(1)
            snap("07-image")
        }

        // Model menu.
        let model = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Model:'")).firstMatch
        if model.waitForExistence(timeout: 5) {
            model.tap()
            sleep(1)
            snap("08-model-menu")
            app.tap()
        }
    }
}
