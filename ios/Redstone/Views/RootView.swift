import SwiftUI
import UIKit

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
                    ConversationDrawer(chat: chat, section: $section, code: code, openSettings: { showSettings = true }) {}
                        .navigationSplitViewColumnWidth(min: 280, ideal: 320, max: 380)
                        .tint(Color.primary)
                } detail: {
                    detail(showsMenuButton: false) {}
                }
            } else {
                DrawerShell(isOpen: $drawerOpen) {
                    detail(showsMenuButton: true) { setDrawer(true) }
                } drawer: {
                    NavigationStack {
                        ConversationDrawer(chat: chat, section: $section, code: code, openSettings: { showSettings = true }) { setDrawer(false) }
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

    /// The chat, or Redstone Code when it's picked in the drawer.
    @ViewBuilder private func detail(showsMenuButton: Bool, openDrawer: @escaping () -> Void) -> some View {
        // On iPhone, a new chat or session has Chat and Code tabs under the composer (the iPad's sidebar has both).
        let tabs = showsMenuButton && code != nil ? $section : nil
        if section == .code, let code {
            CodeRoot(code: code, showsMenuButton: showsMenuButton, openDrawer: openDrawer, section: tabs)
        } else {
            ChatScreen(chat: chat, composer: composer, showsMenuButton: showsMenuButton, openDrawer: openDrawer, section: tabs)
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
    /// Whether a rightward swipe opens the drawer (off while a pushed view needs it for going back).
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
                    // A rightward swipe from anywhere on the conversation opens it, as in the Claude app.
                    .gesture(DrawerPan(enabled: !isOpen && edgeSwipe) { dx in
                        drag = max(0, dx)
                    } ended: { dx, velocity in
                        guard drag != 0 || dx > 0 else { return }
                        setOpen(dx > width * 0.33 || (dx > 20 && velocity > 500))
                    })
            }
        }
    }

    private func setOpen(_ open: Bool) {
        withAnimation(Look.slide) {
            isOpen = open
            drag = 0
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

/// The drawer's open swipe: a UIKit pan, so it can be choosy in ways a SwiftUI drag can't. It begins only for a
/// mostly sideways move to the right, leaves the touch to a horizontal scroller under the finger that can still
/// scroll that way (a wide code block, the quick starts, attachment chips), and the thread's vertical scrolling
/// waits the moment it takes to rule it out, so the two never move together.
struct DrawerPan: UIGestureRecognizerRepresentable {
    var enabled: Bool
    var changed: (CGFloat) -> Void
    var ended: (_ dx: CGFloat, _ velocity: CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let dx = recognizer.translation(in: recognizer.view).x
        switch recognizer.state {
        case .began, .changed:
            changed(dx)
        case .ended:
            ended(dx, recognizer.velocity(in: recognizer.view).x)
        case .cancelled, .failed:
            ended(0, 0)
        default:
            break
        }
    }

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer, let view = pan.view else { return false }
            let v = pan.velocity(in: view)
            guard v.x > 0, v.x > abs(v.y) * 1.4 else { return false }
            var hit = view.hitTest(pan.location(in: view), with: nil)
            while let h = hit, h !== view {
                // Dragging in the text being typed moves the cursor or the selection.
                if h.isFirstResponder, h is UITextInput { return false }
                if let scroll = h as? UIScrollView, scroll.contentSize.width > scroll.bounds.width + 1,
                   scroll.contentOffset.x > -scroll.adjustedContentInset.left + 1 {
                    return false
                }
                hit = h.superview
            }
            return true
        }

        /// Vertical scrolling waits for this pan to fail (it fails at once for an up or down move).
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard let scroll = other.view as? UIScrollView, other === scroll.panGestureRecognizer else { return false }
            return scroll.contentSize.width <= scroll.bounds.width + 1
        }
    }
}
