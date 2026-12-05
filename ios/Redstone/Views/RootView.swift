import SwiftUI

struct RootView: View {
    @Environment(Session.self) private var session

    var body: some View {
        if let chat = session.chat, !chat.signedOut {
            MainView(chat: chat)
                .environment(\.api, chat.api)
                .environment(session.settings)
        } else {
            LoginView()
        }
    }
}

/// Chats on the left (a drawer on iPhone), the conversation on the right.
struct MainView: View {
    @Bindable var chat: ChatStore
    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @State private var column: NavigationSplitViewVisibility = .automatic
    @State private var compactColumn: NavigationSplitViewColumn = .detail
    @State private var showSettings = false
    @State private var lastActive = Date()

    var body: some View {
        NavigationSplitView(columnVisibility: $column, preferredCompactColumn: $compactColumn) {
            ConversationList(chat: chat, showSettings: $showSettings) {
                compactColumn = .detail
            }
            .navigationSplitViewColumnWidth(min: 260, ideal: 300, max: 360)
        } detail: {
            ChatView(chat: chat) { compactColumn = .sidebar }
        }
        .sheet(isPresented: $showSettings) {
            SettingsView(chat: chat)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, Date().timeIntervalSince(lastActive) > 2 {
                Task { await chat.resume() }
            }
            if phase != .active { lastActive = Date() }
        }
    }
}
