import AppIntents
import Foundation

/// "Ask Redstone" in Shortcuts, Spotlight and Siri: opens the app and sends the question in a new chat.
struct AskRedstoneIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask Redstone"
    static let description = IntentDescription("Start a new Redstone chat with a question.")
    static let openAppWhenRun = true

    @Parameter(title: "Question", requestValueDialog: "What do you want to ask?")
    var question: String

    @MainActor
    func perform() async throws -> some IntentResult {
        // The app picks this up on launch, or right away through the URL handler if it is already open.
        UserDefaults.standard.set(question, forKey: "pendingPrompt")
        NotificationCenter.default.post(name: .redstonePrompt, object: nil)
        return .result()
    }
}

struct RedstoneShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskRedstoneIntent(),
            phrases: ["Ask \(.applicationName)", "Start a \(.applicationName) chat"],
            shortTitle: "Ask Redstone",
            systemImageName: "bubble.left.and.text.bubble.right")
    }
}

extension Notification.Name {
    static let redstonePrompt = Notification.Name("redstonePrompt")
}
