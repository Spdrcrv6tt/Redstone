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

    private func tapNeutral() {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.45)).tap()
    }

    private func openChat(_ title: String) {
        let menu = app.buttons["Chats"]
        if menu.waitForExistence(timeout: 5) { menu.tap() }
        let row = app.buttons[title]
        if row.waitForExistence(timeout: 5) {
            // A row near the bottom can sit under the floating search field, which would take the tap.
            if row.frame.maxY > app.frame.height - 200 {
                app.swipeUp(velocity: .slow)
                sleep(1)
            }
            row.tap()
        }
        sleep(1)
    }

    func testTour() {
        XCTAssertTrue(app.textFields["Message"].waitForExistence(timeout: 10))
        sleep(2)
        snap("01-home")

        // The + menu.
        let add = app.buttons["Add"]
        if add.waitForExistence(timeout: 5) {
            add.tap()
            sleep(1)
            snap("02-add-menu")
            tapNeutral()
            sleep(1)
        }

        // "Create an image" in the + menu turns the composer into image mode.
        if add.waitForExistence(timeout: 5) { add.tap() }
        let imageChip = app.buttons["Create an image"]
        if imageChip.waitForExistence(timeout: 5) {
            imageChip.tap()
            sleep(1)
            app.textFields["Message"].typeText("A red brick lighthouse on a rocky coast at dusk, waves breaking over the rocks, 35mm film photo")
            sleep(1)
            snap("03-image-mode")
            let remove = app.buttons["Remove Image mode"]
            if remove.waitForExistence(timeout: 3) { remove.tap() }
            app.textFields["Message"].clearAndType("")
        }

        // The chat list.
        if app.buttons["Chats"].waitForExistence(timeout: 5) {
            app.buttons["Chats"].tap()
            sleep(1)
            snap("04-drawer")
            if app.buttons["Typed debounce with flush"].waitForExistence(timeout: 5) {
                app.buttons["Typed debounce with flush"].tap()
            }
        }
        XCTAssertTrue(app.staticTexts["TypeScript"].waitForExistence(timeout: 5), "code blocks must render with their header")
        sleep(1)
        snap("05-code-reply")

        // Reasoning folds above the reply and opens again.
        let thinking = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Show thinking'")).firstMatch
        if thinking.waitForExistence(timeout: 3) {
            thinking.tap()
            sleep(1)
            snap("06-thinking")
        }

        // Sources and citations.
        openChat("What's new in Ollama")
        let searches = app.buttons["Searched the web"]
        if searches.waitForExistence(timeout: 5) { searches.tap() }
        let tool = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Searched for'")).firstMatch
        if tool.waitForExistence(timeout: 5) { tool.tap() }
        sleep(1)
        snap("07-sources")

        // Send a message and watch it stream.
        let field = app.textFields["Message"]
        if field.waitForExistence(timeout: 5) {
            field.tap()
            field.typeText("How do I time a function?")
            sleep(1)
            snap("08-typing")
            app.buttons["Send"].tap()
            usleep(700_000)
            snap("09-streaming")
            sleep(4)
            snap("10-reply")
        }

        // Generated image.
        openChat("Lighthouse at dusk")
        snap("11-image")

        // Model menu: the model is in the composer, which opens into its card when the field is tapped.
        if app.textFields["Message"].waitForExistence(timeout: 5) { app.textFields["Message"].tap() }
        sleep(1)
        snap("11b-composer-open")
        let model = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Model:'")).firstMatch
        if model.waitForExistence(timeout: 5) {
            model.tap()
            sleep(1)
            snap("12-model-menu")
            tapNeutral()
            sleep(1)
        }

        // Dark appearance: home, a code reply, the chat list, the jump-to-end button.
        XCUIDevice.shared.appearance = .dark
        sleep(2)
        let newChat = app.buttons["toolbar.newChat"]
        if newChat.waitForExistence(timeout: 5) { newChat.tap() }
        sleep(2)
        snap("13-dark-home")
        openChat("Typed debounce with flush")
        snap("14-dark-code")
        app.swipeDown(velocity: .slow)
        sleep(1)
        snap("15-dark-jump")
        if app.buttons["Chats"].waitForExistence(timeout: 5) {
            app.buttons["Chats"].tap()
            sleep(1)
            snap("16-dark-drawer")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
            sleep(1)
        }
        XCUIDevice.shared.appearance = .light
        sleep(1)

        // Redstone Code, laid out like the chats: its sessions in the drawer, one at work (tools, the pinned
        // to-do list, Stop), an edit's diff, and a new session's empty window.
        if app.buttons["Chats"].waitForExistence(timeout: 5) {
            app.buttons["Chats"].tap()
            sleep(1)
        }
        XCTAssertTrue(app.buttons["New Code session"].waitForExistence(timeout: 5), "the drawer offers a new Code session")
        let codeSession = app.buttons["Fix CSV import on Windows line endings"]
        XCTAssertTrue(codeSession.waitForExistence(timeout: 5), "the drawer lists the Code sessions")
        sleep(1)
        snap("17-code-drawer")
        codeSession.tap()
        let editRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Edited importer.ts'")).firstMatch
        XCTAssertTrue(editRow.waitForExistence(timeout: 5), "tool rows render with their summary")
        XCTAssertTrue(app.buttons["code.action"].waitForExistence(timeout: 3))
        sleep(1)
        snap("18-code-session")
        if editRow.isHittable {
            editRow.tap()
            sleep(1)
            snap("19-code-diff")
            app.swipeDown()
            sleep(1)
        }
        let newCode = app.buttons["toolbar.newCode"].firstMatch
        if newCode.waitForExistence(timeout: 3) {
            newCode.tap()
            XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "code.home").firstMatch.waitForExistence(timeout: 3), "a new Code session opens empty, like a new chat")
            sleep(1)
            snap("20-code-new")
        }
        // Back to the chats for the rest of the tour.
        if app.buttons["Chats"].waitForExistence(timeout: 5) {
            app.buttons["Chats"].tap()
            let newChat = app.buttons["New chat"].firstMatch
            if newChat.waitForExistence(timeout: 3) { newChat.tap() }
            sleep(1)
        }

        // run_python in a chat: the folded run opens to the script and what it printed.
        if app.buttons["Chats"].waitForExistence(timeout: 5) {
            app.buttons["Chats"].tap()
            let pythonChat = app.buttons["Two children, one a Tuesday boy"]
            if pythonChat.waitForExistence(timeout: 3) {
                pythonChat.tap()
                let run = app.buttons["python.run"].firstMatch
                XCTAssertTrue(run.waitForExistence(timeout: 5), "a Python run shows in the reply")
                run.tap()
                sleep(1)
                snap("21-python-run")
            }
            if app.buttons["Chats"].waitForExistence(timeout: 5) {
                app.buttons["Chats"].tap()
                let newChat = app.buttons["New chat"].firstMatch
                if newChat.waitForExistence(timeout: 3) { newChat.tap() }
                sleep(1)
            }
        }

        // A drawing from run_python under the reply, with its DXF as a download.
        if app.buttons["Chats"].waitForExistence(timeout: 5) {
            app.buttons["Chats"].tap()
            let drawingChat = app.buttons["Drain grate drawing"]
            if drawingChat.waitForExistence(timeout: 3) {
                drawingChat.tap()
                sleep(1)
                snap("21b-drawing")
                let download = app.buttons["Download drain-grate.dxf"].firstMatch
                for _ in 0..<3 where !(download.exists && download.isHittable) { app.swipeUp() }
                XCTAssertTrue(download.exists, "the DXF shows as a download under the drawing")
                snap("21c-drawing-download")
            }
            if app.buttons["Chats"].waitForExistence(timeout: 5) {
                app.buttons["Chats"].tap()
                let newChat = app.buttons["New chat"].firstMatch
                if newChat.waitForExistence(timeout: 3) { newChat.tap() }
                sleep(1)
            }
        }

        // Memory: the "Saved to memory" line in a reply, then Settings > Saved memories.
        if app.buttons["Chats"].waitForExistence(timeout: 5) {
            app.buttons["Chats"].tap()
            let memoryChat = app.buttons["Quick vegetarian dinner"]
            if memoryChat.waitForExistence(timeout: 3) {
                memoryChat.tap()
                sleep(1)
                snap("22-memory-saved")
            }
            if app.buttons["Chats"].waitForExistence(timeout: 5) {
                app.buttons["Chats"].tap()
                let settingsButton = app.buttons["Settings"].firstMatch
                if settingsButton.waitForExistence(timeout: 3) {
                    settingsButton.tap()
                    let saved = app.buttons["Saved memories"].firstMatch
                    for _ in 0..<4 where !(saved.exists && saved.isHittable) { app.swipeUp() }
                    if saved.waitForExistence(timeout: 3) {
                        saved.tap()
                        sleep(1)
                        snap("23-memory-list")
                        app.navigationBars.buttons.firstMatch.tap()
                    }
                    let done = app.buttons["Done"].firstMatch
                    if done.waitForExistence(timeout: 3) { done.tap() }
                    sleep(1)
                }
            }
        }

        // Live, from a new chat: the composer's glass morphs into mute, the wave and end.
        // Opt-in (TEST_RUNNER_TOUR_LIVE=1 xcodebuild test ...): it asks for the microphone and speech
        // recognition, and on a Mac the run then lingered after the tests passed, so CI leaves it out.
        guard ProcessInfo.processInfo.environment["TOUR_LIVE"] == "1" else { return }
        if app.buttons["toolbar.newChat"].waitForExistence(timeout: 3) { app.buttons["toolbar.newChat"].tap() }
        sleep(1)
        let live = app.buttons["composer.action"]
        if live.waitForExistence(timeout: 5), live.label == "Talk live" {
            addUIInterruptionMonitor(withDescription: "permissions") { alert in
                for label in ["Allow", "OK"] where alert.buttons[label].exists {
                    alert.buttons[label].tap()
                    return true
                }
                return false
            }
            live.tap()
            sleep(1)
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.14)).tap()
            sleep(2)
            snap("20-live")
            let end = app.buttons["End Live"]
            if end.waitForExistence(timeout: 3) { end.tap() }
            sleep(1)
            snap("21-after-live")
        }
    }
}

/// The + menu's pickers and the drawer swipe, checked on their own so a failure here never cuts the tour short.
final class AttachAndSwipeTests: XCTestCase {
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

    /// The system pickers run in their own process; the springboard sees their windows.
    private func dismissPicker() {
        for label in ["Cancel", "Close", "Done"] where app.buttons[label].exists {
            app.buttons[label].tap()
            sleep(1)
            return
        }
        app.swipeDown(velocity: .fast)
        sleep(1)
    }

    /// The new chat, the composer open and a reply, in dark (the way John uses it), launched dark: the CI simulator
    /// ignores XCUIDevice's appearance switch.
    func testDarkLook() {
        app.terminate()
        app.launchArguments = ["-demo", "-demo-dark"]
        app.launch()
        XCTAssertTrue(app.textFields["Message"].waitForExistence(timeout: 10))
        sleep(2)
        snap("K1-dark-home")
        app.textFields["Message"].tap()
        sleep(1)
        snap("K2-dark-composer-open")
        app.textFields["Message"].typeText("How do I time a function?")
        sleep(1)
        snap("K3-dark-typing")
        app.buttons["Send"].tap()
        sleep(5)
        snap("K4-dark-reply")
        if app.buttons["tab.code"].exists || app.buttons["toolbar.newChat"].waitForExistence(timeout: 3) {
            app.buttons["toolbar.newChat"].tap()
            sleep(1)
            let code = app.buttons["tab.code"]
            if code.waitForExistence(timeout: 3) {
                code.tap()
                sleep(2)
                snap("K5-dark-code-home")
            }
        }
    }

    func testAddMenuOpensPickers() {
        XCTAssertTrue(app.textFields["Message"].waitForExistence(timeout: 10))
        sleep(1)
        let add = app.buttons["Add"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))

        add.tap()
        let photos = app.buttons["Photos"]
        XCTAssertTrue(photos.waitForExistence(timeout: 3), "the + menu lists Photos")
        photos.tap()
        // Pick the first photo in the library (the simulator ships a few) and add it.
        // On CI the simulator's library often never finishes loading; then this only checks that the picker opened.
        // The picker runs in another process, so XCTest sees its cells but not as hittable: tap by position.
        let photo = app.images.matching(NSPredicate(format: "identifier BEGINSWITH 'PXGGridLayout'")).firstMatch
        if photo.waitForExistence(timeout: 25) {
            sleep(1)
            snap("A1-photos-picker")
            photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            sleep(1)
            snap("A1a-photo-selected")
            // The checkmark at the top right ("Done") adds the selection. Listing the picker's buttons by index
            // failed: its hierarchy changes between the listing and the lookup.
            let done = app.buttons["Done"].firstMatch
            if done.waitForExistence(timeout: 3) {
                done.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            } else {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.905, dy: 0.165)).tap()
            }
            XCTAssertTrue(app.buttons["Remove Photo.jpg"].waitForExistence(timeout: 15), "a picked photo shows in the composer")
            snap("A1b-photo-attached")
            app.buttons["Remove Photo.jpg"].tap()
        } else {
            snap("A1-photos-picker")
            dismissPicker()
        }

        add.tap()
        let files = app.buttons["Files and code"]
        XCTAssertTrue(files.waitForExistence(timeout: 3), "the + menu lists Files and code")
        files.tap()
        sleep(3)
        snap("A2-files-picker")
        dismissPicker()
        snap("A3-after-pickers")
    }

    /// The demo "hears" a sentence a word at a time: the words show as they come, then land in the box.
    func testDictation() {
        let field = app.textFields["Message"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        sleep(1)
        let mic = app.buttons["Dictate"]
        XCTAssertTrue(mic.waitForExistence(timeout: 5))
        mic.tap()
        sleep(3)
        snap("D1-dictating")
        let done = app.buttons["Done dictating"]
        XCTAssertTrue(done.exists, "dictating shows Done")
        XCTAssertTrue(app.buttons["Cancel dictation"].exists, "dictating shows Cancel")
        done.tap()
        sleep(2)
        snap("D2-dictated")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        let dictated = field.value as? String ?? ""
        XCTAssertTrue(dictated.contains("coffee"), "the dictated text lands in the box: \(dictated)")

        // Cancel puts the box back as it was.
        mic.tap()
        sleep(2)
        snap("D3-dictating-more")
        app.buttons["Cancel dictation"].tap()
        sleep(1)
        XCTAssertEqual(field.value as? String ?? "", dictated, "cancel restores the box")
    }

    /// While the demo reply thinks, the status line says what it's doing.
    func testThinkingStatus() {
        let field = app.textFields["Message"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("How do I time a function?")
        app.buttons["composer.action"].tap()
        let steps = ["Thinking about how to time a function", "Comparing ContinuousClock and Date", "Drafting the reply"]
        let status = app.staticTexts.matching(NSPredicate(format: "label IN %@", steps)).firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 5), "a status line shows while thinking")
        snap("S1-thinking-status")
        sleep(6)
        snap("S2-after-reply")
    }

    func testSwipeOpensDrawer() {
        XCTAssertTrue(app.textFields["Message"].waitForExistence(timeout: 10))
        sleep(1)
        // From the middle of the screen, not the edge.
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.45))
        start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.47)))
        sleep(1)
        snap("A4-swipe-open")
        XCTAssertTrue(app.buttons["New chat"].firstMatch.waitForExistence(timeout: 3), "a swipe from mid-screen opens the chat list")
    }
}

private extension XCUIElement {
    /// Replaces the field's text (selecting all first).
    func clearAndType(_ text: String) {
        guard let current = value as? String, !current.isEmpty else { typeText(text); return }
        tap()
        typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count) + text)
    }
}
