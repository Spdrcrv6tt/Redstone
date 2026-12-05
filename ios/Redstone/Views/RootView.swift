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

/// iPhone: the conversation fills the screen and chats slide in from the left (as in Gemini).
/// iPad: chats stay in a sidebar.
struct MainView: View {
    @Bindable var chat: ChatStore
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase
    @State private var composer = ComposerModel()
    @State private var drawerOpen = false
    @State private var showSettings = false
    @State private var lastActive = Date()

    var body: some View {
        Group {
            if sizeClass == .regular {
                NavigationSplitView {
                    ConversationDrawer(chat: chat, showSettings: $showSettings, showsClose: false) {}
                        .navigationSplitViewColumnWidth(min: 280, ideal: 320, max: 380)
                } detail: {
                    ChatScreen(chat: chat, composer: composer, showsMenuButton: false) { drawerOpen = true }
                }
            } else {
                DrawerShell(isOpen: $drawerOpen) {
                    ChatScreen(chat: chat, composer: composer, showsMenuButton: true) {
                        withAnimation(.smooth(duration: 0.32)) { drawerOpen = true }
                    }
                } drawer: {
                    ConversationDrawer(chat: chat, showSettings: $showSettings) {
                        withAnimation(.smooth(duration: 0.32)) { drawerOpen = false }
                    }
                }
            }
        }
        .sheet(isPresented: $showSettings) { SettingsView(chat: chat) }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, Date().timeIntervalSince(lastActive) > 2 {
                Task { await chat.resume() }
            }
            if phase != .active { lastActive = Date() }
        }
    }
}

/// A left drawer over the main content, opened by the menu button or an edge swipe.
struct DrawerShell<Main: View, Drawer: View>: View {
    @Binding var isOpen: Bool
    @ViewBuilder var main: () -> Main
    @ViewBuilder var drawer: () -> Drawer
    @GestureState private var drag: CGFloat = 0

    var body: some View {
        GeometryReader { geo in
            // Full width, as in Gemini: the drawer replaces the conversation while it is open.
            let width = geo.size.width
            let offset = isOpen ? min(0, drag) : max(-width, -width + drag)
            let progress = 1 + offset / width
            ZStack(alignment: .leading) {
                main()
                    .offset(x: (offset + width) * 0.18)
                    .allowsHitTesting(!isOpen)
                    .accessibilityHidden(isOpen)
                Color.black.opacity(0.35 * progress)
                    .ignoresSafeArea()
                    .allowsHitTesting(isOpen)
                    .onTapGesture { withAnimation(.smooth(duration: 0.3)) { isOpen = false } }
                // Only in the tree while open or being dragged, so the closed drawer can't be reached
                // by VoiceOver or UI tests and costs nothing.
                if isOpen || drag != 0 {
                    drawer()
                        .frame(width: width)
                        .background(Look.canvas)
                        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 0, bottomLeadingRadius: 0, bottomTrailingRadius: 28, topTrailingRadius: 28, style: .continuous))
                        .shadow(color: .black.opacity(isOpen ? 0.25 : 0), radius: 24, x: 6)
                        .offset(x: offset)
                        .ignoresSafeArea(edges: .vertical)
                        .transition(.move(edge: .leading))
                }
            }
            .gesture(
                DragGesture(minimumDistance: 12)
                    .updating($drag) { value, state, _ in
                        let fromEdge = value.startLocation.x < 28
                        if isOpen || fromEdge { state = value.translation.width }
                    }
                    .onEnded { value in
                        let fromEdge = value.startLocation.x < 28
                        withAnimation(.smooth(duration: 0.3)) {
                            if isOpen, value.translation.width < -width * 0.3 { isOpen = false }
                            else if !isOpen, fromEdge, value.translation.width > width * 0.3 { isOpen = true }
                        }
                    })
        }
    }
}
