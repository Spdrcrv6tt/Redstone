import SwiftUI

/// What the main area shows: the chats, or Redstone Code.
enum AppSection: Hashable, Sendable { case chats, code }

struct RootView: View {
    @Environment(Session.self) private var session

    var body: some View {
        if let chat = session.chat, !chat.signedOut {
            MainView(chat: chat, code: session.code)
                .environment(\.api, chat.api)
                .environment(session.settings)
        } else {
            LoginView()
        }
    }
}

/// iPhone: the conversation fills the screen and the chat list slides in from the left, pushing it aside.
/// iPad: the chat list stays in a sidebar.
struct MainView: View {
    @Bindable var chat: ChatStore
    var code: CodeStore?
    @Environment(Session.self) private var session
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase
    @State private var composer = ComposerModel()
    @State private var drawerOpen = false
    @State private var showSettings = false
    @State private var lastActive = Date()
    @State private var section: AppSection = .chats

    var body: some View {
        Group {
            if sizeClass == .regular {
                NavigationSplitView {
                    ConversationDrawer(chat: chat, section: $section, codeRunning: codeRunning, openSettings: { showSettings = true }) {}
                        .navigationSplitViewColumnWidth(min: 280, ideal: 320, max: 380)
                        .tint(Color.primary)
                } detail: {
                    detail(showsMenuButton: false) {}
                }
            } else {
                // In an open Code session the left edge belongs to the back swipe, not the drawer.
                DrawerShell(isOpen: $drawerOpen, edgeSwipe: !(section == .code && !(code?.path.isEmpty ?? true))) {
                    detail(showsMenuButton: true) { setDrawer(true) }
                } drawer: {
                    NavigationStack {
                        ConversationDrawer(chat: chat, section: $section, codeRunning: codeRunning, openSettings: { showSettings = true }) { setDrawer(false) }
                    }
                    .tint(Color.primary)
                }
            }
        }
        .onChange(of: session.pendingPrompt) { _, prompt in
            if prompt != nil { section = .chats }
        }
        .sheet(isPresented: $showSettings) { SettingsView(chat: chat) }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, Date().timeIntervalSince(lastActive) > 2 {
                Task { await chat.resume() }
                if section == .code, let code { Task { await code.resume() } }
            }
            if phase != .active { lastActive = Date() }
        }
    }

    private var codeRunning: Bool { code?.sessions.contains(where: \.running) ?? false }

    /// The chat, or Redstone Code when it's picked in the drawer.
    @ViewBuilder private func detail(showsMenuButton: Bool, openDrawer: @escaping () -> Void) -> some View {
        if section == .code, let code {
            CodeRoot(code: code, showsMenuButton: showsMenuButton, openDrawer: openDrawer)
        } else {
            ChatScreen(chat: chat, composer: composer, showsMenuButton: showsMenuButton, openDrawer: openDrawer)
        }
    }

    private func setDrawer(_ open: Bool) {
        if open {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        withAnimation(Look.slide) { drawerOpen = open }
    }
}

/// A drawer that slides in from the left and pushes the main view aside, as in current assistant apps.
/// Open it with the menu button or a swipe from the left edge; close it by tapping or swiping the
/// dimmed conversation, or by picking a chat. The gestures sit only on the edge and on the dimmed part,
/// so they never fight the thread's scrolling or the chat list's swipe actions.
struct DrawerShell<Main: View, Drawer: View>: View {
    @Binding var isOpen: Bool
    /// Whether a swipe from the left edge opens the drawer (off while a pushed view needs it for going back).
    var edgeSwipe = true
    @ViewBuilder var main: () -> Main
    @ViewBuilder var drawer: () -> Drawer
    @State private var drag: CGFloat = 0

    var body: some View {
        GeometryReader { geo in
            let width = min(geo.size.width * 0.84, 360)
            let x = min(width, max(0, (isOpen ? width : 0) + drag))
            let progress = width > 0 ? x / width : 0
            let showing = isOpen || drag != 0

            ZStack(alignment: .topLeading) {
                if showing {
                    drawer()
                        .frame(width: width)
                        .offset(x: x - width)
                        .transition(.move(edge: .leading))
                        .accessibilityAction(.escape) { setOpen(false) }
                }

                main()
                    .frame(width: geo.size.width, height: geo.size.height)
                    .overlay {
                        if showing {
                            Color.black.opacity(0.3 * progress)
                                .ignoresSafeArea()
                                .contentShape(Rectangle())
                                .onTapGesture { setOpen(false) }
                                .gesture(closeDrag(width))
                                .accessibilityLabel("Close chats")
                                .accessibilityAddTraits(.isButton)
                        }
                    }
                    .offset(x: x)
                    .accessibilityHidden(isOpen)
                    .simultaneousGesture(openDrag(width), including: isOpen || !edgeSwipe ? .subviews : .all)
            }
        }
    }

    private func setOpen(_ open: Bool) {
        withAnimation(Look.slide) {
            isOpen = open
            drag = 0
        }
    }

    /// From the left edge of the closed conversation, rightward.
    private func openDrag(_ width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 14, coordinateSpace: .global)
            .onChanged { value in
                guard !isOpen, value.startLocation.x < 28, abs(value.translation.width) > abs(value.translation.height) else { return }
                drag = max(0, value.translation.width)
            }
            .onEnded { value in
                guard !isOpen, drag != 0 else { return }
                setOpen(value.translation.width > width * 0.33 || value.predictedEndTranslation.width > width * 0.6)
            }
    }

    /// On the dimmed conversation while open, leftward.
    private func closeDrag(_ width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 8)
            .onChanged { value in drag = min(0, value.translation.width) }
            .onEnded { value in
                setOpen(!(value.translation.width < -width * 0.25 || value.predictedEndTranslation.width < -width * 0.45))
            }
    }
}
