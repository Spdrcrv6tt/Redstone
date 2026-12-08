import SwiftUI

/// The conversation screen: glass top bar (chats, model, new chat), the thread or the home greeting,
/// and the floating composer with the content scrolling under it.
struct ChatScreen: View {
    @Bindable var chat: ChatStore
    @Bindable var composer: ComposerModel
    let showsMenuButton: Bool
    var openDrawer: () -> Void
    @Environment(Session.self) private var session
    @Environment(SettingsStore.self) private var settings
    @State private var liveMode = false
    @State private var exportText: String?
    @State private var confirmDelete = false
    @State private var renaming = false
    @State private var renameText = ""
    @State private var awayFromBottom = false
    /// Top of the floating bar on screen, for the thread's fade under it.
    @State private var barTop: CGFloat = .infinity
    /// Set when another chat opens: scroll to the top of its latest response once its messages are in.
    @State private var landOnLatest = false
    @State private var viewport: CGFloat = 0
    /// Top of your latest message and the end of the thread, in the thread's own coordinates.
    @State private var exchangeTop: CGFloat = 0
    @State private var exchangeEnd: CGFloat = 0
    @State private var userScrolled = false
    /// Height of the floating bar (composer, quick starts, errors); the thread and greeting keep clear of it.
    @State private var barHeight: CGFloat = 0

    private var isHome: Bool { chat.messages.isEmpty && !chat.liveActive && !chat.loadingConversation }
    private var composerIsBlank: Bool { composer.text.isEmpty && composer.mode == .chat && composer.attachments.isEmpty }

    /// The ember glow: always on a new chat, otherwise only while a reply is being written or Live is open.
    private var glow: Double {
        if liveMode { return 1 }
        if isHome { return composerIsBlank ? 0.7 : 1 }
        return chat.liveActive ? 0.55 : 0
    }

    var body: some View {
        NavigationStack {
            ZStack {
                Look.canvas.ignoresSafeArea()
                EmberGlow(intensity: max(glow, 0.55))
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .ignoresSafeArea()
                    .opacity(glow > 0 ? 1 : 0)
                    .animation(.smooth(duration: 0.8), value: glow)
                if isHome {
                    HomeView(chat: chat)
                        .padding(.bottom, barHeight)
                        .transition(.opacity)
                } else {
                    thread
                }
            }
            .animation(.smooth(duration: 0.3), value: isHome)
            // The bar floats over the content, pinned to the bottom of the safe area (the keyboard's top
            // while typing). A safe-area bar would reserve its first height and keep it while the field
            // grows, pushing the composer under the keyboard; as an overlay it is always placed by its
            // real size, and the thread and greeting make room for it through `barHeight`.
            .overlay(alignment: .bottom) { bottomBar }
            .toolbar { toolbar }
            .navigationBarTitleDisplayMode(.inline)
        }
        // Controls stay neutral; the ember accent is kept for send, Live and links.
        .tint(Color.primary)
        .attachmentPickers(chat: chat, composer: composer)
        .sheet(item: Binding(get: { exportText.map { ShareText(text: $0) } }, set: { exportText = $0?.text })) { item in
            ShareSheet(items: [item.text])
        }
        .alert("Rename chat", isPresented: $renaming) {
            TextField("Title", text: $renameText)
            Button("Cancel", role: .cancel) {}
            Button("Save") { if let id = chat.selectedId { chat.rename(id, to: renameText) } }
        }
        .confirmationDialog("Delete this chat?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { if let id = chat.selectedId { chat.delete(id) } }
        } message: {
            Text("It is deleted from Redstone on every device.")
        }
        .sensoryFeedback(.impact(weight: .light), trigger: settings.haptics ? chat.sendCount : 0)
        .sensoryFeedback(.success, trigger: settings.haptics ? chat.finishCount : 0)
        .task(id: session.pendingPrompt) {
            if let prompt = session.pendingPrompt {
                session.pendingPrompt = nil
                await chat.send(prompt, attachments: [])
            }
        }
    }

    // MARK: Top bar

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if showsMenuButton {
            ToolbarItem(placement: .topBarLeading) {
                Button(action: openDrawer) { Image(systemName: "line.3.horizontal") }
                    .accessibilityLabel("Chats")
            }
            ToolbarSpacer(.fixed, placement: .topBarLeading)
        }
        ToolbarItem(placement: .topBarLeading) {
            Menu {
                ModelMenuItems(chat: chat)
            } label: {
                HStack(spacing: 5) {
                    Text(chat.currentModel.map(ModelNames.short) ?? ModelNames.short(name: chat.currentModelName))
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 6)
            }
            .accessibilityLabel("Model: \(chat.currentModelName)")
        }
        if !isHome {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    chat.newChat()
                    composer.reset()
                } label: { Image(systemName: "square.and.pencil") }
                    .accessibilityLabel("New chat")
                    .accessibilityIdentifier("toolbar.newChat")
                if chat.selectedId != nil {
                    Menu {
                        Button { exportText = MarkdownExport.text(title: chat.title, messages: chat.messages) } label: {
                            Label("Share chat", systemImage: "square.and.arrow.up")
                        }
                        Button {
                            renameText = chat.title
                            renaming = true
                        } label: { Label("Rename", systemImage: "pencil") }
                        if let id = chat.selectedId {
                            let pinned = chat.conversations.first { $0.id == id }?.pinned ?? false
                            Button { chat.togglePin(id) } label: {
                                Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin")
                            }
                        }
                        Divider()
                        Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
                    } label: { Image(systemName: "ellipsis") }
                        .accessibilityLabel("Chat options")
                }
            }
        }
    }

    // MARK: Bottom bar

    private var bottomBar: some View {
        VStack(spacing: 12) {
            if let error = chat.error {
                ErrorBanner(text: error) { withAnimation(.smooth) { chat.error = nil } }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if isHome && !liveMode && composerIsBlank {
                SuggestionRow(composer: composer) { withAnimation(Look.morph) { liveMode = true } }
                    .transition(.opacity.combined(with: .offset(y: 12)))
            }
            ComposerView(chat: chat, composer: composer, liveMode: $liveMode)
        }
        .animation(Look.morph, value: isHome && !liveMode && composerIsBlank)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
            barHeight = frame.height
            barTop = frame.minY
        }
    }

    // MARK: Thread

    /// Where the camera lands, as in the Claude app: your latest message just under the top bar, with
    /// the end of the previous reply peeking above it and the new reply below. When you send, your
    /// message glides up there and stays while the reply builds and sweeps in underneath; opening a
    /// chat lands the same way. Long messages are clipped (Show more) so the reply stays in view. Below
    /// the last message there is only as much room as it takes for the latest exchange to reach that spot,
    /// so the thread never scrolls past its end.
    private var thread: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    let lastUserId = chat.messages.last(where: \.isUser)?.id
                    ForEach(chat.messages) { m in
                        MessageRow(message: m, chat: chat, isLast: m.id == lastAssistantId)
                            .equatable()
                            // Spacing lives on the rows so a message's own top room is part of it:
                            // the camera lands on that room, keeping the message clear of the blur.
                            .padding(.top, m.isUser ? Self.userGap : Self.gap)
                            .background {
                                if m.id == lastUserId {
                                    Color.clear
                                        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("thread")).minY } action: { exchangeTop = $0 }
                                }
                            }
                            .id(m.id)
                    }
                    if chat.liveActive {
                        LiveReply(chat: chat, viewport: viewport)
                            .padding(.top, Self.gap)
                            .id("live")
                    }
                    Color.clear.frame(height: 1)
                        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("thread")).minY } action: { exchangeEnd = $0 }
                        .padding(.top, Self.gap)
                        .id("bottom")
                    Color.clear.frame(height: tailSpace)
                }
                .coordinateSpace(.named("thread"))
                .frame(maxWidth: 740)
                .padding(.horizontal, 20)
                .frame(maxWidth: .infinity)
            }
            .overlay {
                if chat.loadingConversation && chat.messages.isEmpty {
                    ThinkingMark(size: 32)
                }
            }
            // The content scrolls under the floating bar but its end stops above it.
            .safeAreaPadding(.bottom, barHeight)
            // and fades out just above the bar, the way content fades under system bars, so text never
            // shows crisp between the pieces of glass. Only the thread fades; the glow behind stays.
            .mask { ThreadMask(barTop: barTop) }
            .defaultScrollAnchor(.top, for: .alignment)
            .scrollDismissesKeyboard(.interactively)
            .scrollEdgeEffectStyle(.soft, for: .all)
            .onScrollGeometryChange(for: Bool.self) { geo in
                // How far the end of the last message (not the space after it) is below the screen.
                geo.contentSize.height - tailSpace + geo.contentInsets.bottom - geo.visibleRect.maxY > 240
            } action: { _, away in
                withAnimation(.snappy(duration: 0.25)) { awayFromBottom = away }
            }
            // The visible height between the top bar and the composer (insets excluded).
            .onScrollGeometryChange(for: CGFloat.self) { $0.containerSize.height } action: { _, h in viewport = h }
            .overlay(alignment: .bottom) {
                if awayFromBottom {
                    Button {
                        withAnimation(.smooth(duration: 0.4)) { proxy.scrollTo("bottom", anchor: .bottom) }
                    } label: {
                        Image(systemName: "arrow.down")
                            .font(.system(size: 15, weight: .semibold))
                            .frame(width: 22, height: 22)
                    }
                    .buttonStyle(.glass)
                    .buttonBorderShape(.circle)
                    .padding(.bottom, barHeight + 10)
                    .transition(.scale(scale: 0.5).combined(with: .opacity))
                    .accessibilityLabel("Scroll to the end")
                }
            }
            // Sent: your message to the top while the reply builds.
            // Only re-settle the camera while you haven't scrolled yourself since sending.
            .onScrollPhaseChange { _, phase in
                if phase == .interacting || phase == .tracking { userScrolled = true }
            }
            .onChange(of: chat.revealStart) { _, start in
                if start != nil, !userScrolled { glide(proxy) { chat.messages.last(where: \.isUser)?.id } }
            }
            .onChange(of: chat.finishCount) { _, _ in
                if !userScrolled { glide(proxy) { chat.messages.last(where: \.isUser)?.id } }
            }
            .onChange(of: chat.sendCount) { _, _ in
                userScrolled = false
                // Your message's id changes when the server confirms it, so look it up when scrolling.
                glide(proxy) { chat.messages.last(where: \.isUser)?.id }
            }
            // Another chat: land on the top of its latest response once its messages are in.
            .onChange(of: chat.selectedId) { _, new in
                // Not when a first send gives a new chat its id: that reply is live and has its own camera.
                guard new != nil, !chat.liveActive else { return }
                landOnLatest = true
                land(proxy)
            }
            .onChange(of: chat.messages.count) { _, _ in land(proxy) }
            // Coming from the new-chat screen the thread is created by the same change, so it never
            // sees it; land when it first appears instead.
            .onAppear {
                guard !chat.liveActive else { return }
                landOnLatest = true
                land(proxy)
            }
        }
    }

    private func land(_ proxy: ScrollViewProxy) {
        guard landOnLatest, !chat.messages.isEmpty,
              let id = chat.messages.last(where: \.isUser)?.id ?? chat.messages.last?.id else { return }
        landOnLatest = false
        // Again once the chat list has slid away, since its animation can cut the first scroll short.
        Task { @MainActor in
            for delay in [40, 420] {
                try? await Task.sleep(for: .milliseconds(delay))
                guard !chat.liveActive else { return }
                proxy.scrollTo(id, anchor: .top)
            }
        }
    }

    /// Room after the last message: just enough for your latest message to reach its landing spot (the
    /// top of its row at the top of the visible area), none once the latest exchange fills the screen.
    private var tailSpace: CGFloat {
        max(0, viewport - (exchangeEnd - exchangeTop) - 1)
    }

    /// Space between rows, and above your messages (more, so the landing keeps them clear of the blur).
    private static let gap: CGFloat = 28
    private static let userGap: CGFloat = 36

    /// Glides the target to the top of the screen once it's laid out (a view added in the same update
    /// can't be scrolled to), and once more after the keyboard has finished closing, since its inset
    /// change can cut the first glide short. The target is looked up each time.
    private func glide(_ proxy: ScrollViewProxy, to target: @escaping () -> AnyHashable?) {
        Task { @MainActor in
            for delay in [60, 380] {
                try? await Task.sleep(for: .milliseconds(delay))
                guard let id = target() else { return }
                withAnimation(.smooth(duration: 0.45)) { proxy.scrollTo(id, anchor: .top) }
            }
        }
    }

    private var lastAssistantId: String? {
        guard !chat.liveActive, let last = chat.messages.last, !last.isUser else { return nil }
        return last.id
    }
}

/// The reply being written. While it builds it stays out of sight behind a status line; then the whole
/// reply sweeps in from the top, fast, behind a soft edge. The sweep starts when the reply is complete,
/// or as soon as a full screen of it is ready (the rest keeps arriving below the fold, where the sweep
/// gets to it), so it ends about when the text does. Generated images show at once: they carry their
/// own progress.
private struct LiveReply: View {
    let chat: ChatStore
    let viewport: CGFloat
    @State private var height: CGFloat = 0

    /// Soft edge of the sweep, and its speed: a screen in under half a second, a long reply in ~0.8 s.
    private let band: CGFloat = 170
    private var speed: CGFloat { max(1700, height / 0.8) }

    var body: some View {
        if let live = chat.live {
            let message = chat.replyComplete ? live.message : live.message.closingOpenMarkers()
            let hasImages = !(message.images ?? []).isEmpty
            Group {
                if let start = chat.revealStart {
                    TimelineView(.animation) { context in
                        let front = CGFloat(context.date.timeIntervalSince(start)) * speed
                        AssistantBody(message: message, streaming: !chat.replyComplete, chat: chat)
                            .mask(alignment: .top) { SweepMask(front: front, band: band) }
                            .onChange(of: front > height + band && chat.replyComplete) { _, done in
                                if done { chat.revealDone = true }
                            }
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                } else if hasImages {
                    AssistantBody(message: message, streaming: true, chat: chat)
                } else {
                    BuildingStatus(message: message)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        // The reply, laid out but unseen, to know when a screen of it is ready.
                        .background(alignment: .topLeading) {
                            AssistantBody(message: message, streaming: true, chat: chat)
                                .fixedSize(horizontal: false, vertical: true)
                                .hidden()
                                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                                .accessibilityHidden(true)
                                .allowsHitTesting(false)
                        }
                }
            }
            .onChange(of: height) { _, h in
                if chat.revealStart == nil, viewport > 0, h >= viewport { chat.beginReveal() }
            }
            .onChange(of: hasImages) { _, has in
                if has { chat.beginReveal() }
            }
        }
    }
}

/// What a thread shows through: nothing under the status bar (text there clashed with the clock), fading in over the
/// floating header (full strength just below it), and fading out again just above the floating composer.
struct ThreadMask: View {
    let barTop: CGFloat

    var body: some View {
        GeometryReader { geo in
            let minY = geo.frame(in: .global).minY
            let fadeEnd = barTop - minY + 10
            VStack(spacing: 0) {
                Color.clear
                    .frame(height: max(0, Self.statusBar - minY))
                LinearGradient(colors: [.black.opacity(0), .black], startPoint: .top, endPoint: .bottom)
                    .frame(height: 72)
                Color.black
                LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom)
                    .frame(height: 34)
                Color.clear
                    .frame(height: max(0, geo.size.height - fadeEnd))
            }
        }
        .ignoresSafeArea()
    }

    private static var statusBar: CGFloat {
        (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.keyWindow?.safeAreaInsets.top ?? 54
    }
}

/// What shows while a reply builds: the turning mark, a short status, and web searches as they happen.
private struct BuildingStatus: View {
    let message: Message

    private var status: String {
        if let status = message.status, message.content.isEmpty { return status }
        if message.tools?.contains(where: { $0.status == "running" }) == true { return "Searching" }
        if !message.content.isEmpty { return "Writing" }
        if !(message.thinking ?? "").isEmpty { return "Thinking" }
        return "Working on it"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let tools = message.tools, !tools.isEmpty {
                ToolActivityView(tools: tools) { _ in }
            }
            HStack(spacing: 10) {
                ThinkingMark(size: 22)
                ShimmerText(text: status)
                    .contentTransition(.opacity)
            }
            .font(.body)
        }
    }
}

/// Top-down wipe: solid above the front, a soft band at it, clear below.
struct SweepMask: View {
    let front: CGFloat
    let band: CGFloat

    var body: some View {
        VStack(spacing: 0) {
            Rectangle().frame(height: max(0, front - band))
            LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom)
                .frame(height: band)
            Spacer(minLength: 0)
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }
}

extension Message {
    /// This message with any bold or inline code left open at the end of its text closed, for a reply
    /// shown before it's complete.
    func closingOpenMarkers() -> Message {
        var copy = self
        copy.content = MarkdownBlocks.closeOpenMarkers(content)
        return copy
    }
}

/// Short display names for model tags, the way assistant apps label their models.
enum ModelNames {
    static func short(_ m: ModelInfo) -> String {
        let pretty = short(name: m.name)
        return m.parameterSize.isEmpty || pretty.contains(m.parameterSize) ? pretty : "\(pretty) \(m.parameterSize)"
    }

    /// "qwen4:35b-a3b-64k" -> "Qwen4"; used before the model list has loaded.
    static func short(name: String) -> String {
        let base = name.split(separator: ":").first.map(String.init) ?? name
        // "gemini-3.8-flash-lite" -> "Gemini 3.8 Flash Lite"
        if base.lowercased().hasPrefix("gemini-") {
            return base.split(separator: "-").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
        }
        return base.replacingOccurrences(of: "qwen", with: "Qwen").replacingOccurrences(of: "gemma", with: "Gemma")
            .replacingOccurrences(of: "llama", with: "Llama").replacingOccurrences(of: "deepseek", with: "DeepSeek")
            .replacingOccurrences(of: "glm-", with: "GLM ").replacingOccurrences(of: "glm", with: "GLM")
    }
}

enum MarkdownExport {
    static func text(title: String, messages: [Message]) -> String {
        var out = ["# \(title)", ""]
        for m in messages {
            out.append(m.isUser ? "## You" : "## \(m.model ?? "Assistant")")
            out.append("")
            if !m.content.isEmpty { out.append(m.content); out.append("") }
            let sources = m.citationSources
            if !sources.isEmpty {
                out.append("Sources:")
                for (i, s) in sources.enumerated() { out.append("\(i + 1). [\(s.title)](\(s.url))") }
                out.append("")
            }
        }
        return out.joined(separator: "\n")
    }
}
