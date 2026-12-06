import SwiftUI

/// Redstone Code's screen, laid out like the chat: the glass top bar (chats, the folder or the session's title,
/// new session, options), the session's messages, replies and tool rows on the gray page (or the greeting of a
/// new session), and the to-do list and composer floating at the bottom.
struct CodeSessionView: View {
    @Bindable var code: CodeStore
    var showsMenuButton = false
    var openDrawer: () -> Void = {}
    @Environment(SettingsStore.self) private var settings
    @State private var draft = ""
    @State private var barHeight: CGFloat = 0
    @State private var barTop: CGFloat = .infinity
    @State private var awayFromBottom = false
    @State private var renaming = false
    @State private var renameText = ""
    @State private var confirmDelete = false

    /// No session open and none being created: a new session's empty window.
    private var isHome: Bool { code.openId == nil && code.starting == nil }

    var body: some View {
        ZStack {
            Look.canvas.ignoresSafeArea()
            EmberGlow(intensity: isHome ? 0.7 : 0.55)
                .frame(maxHeight: .infinity, alignment: .bottom)
                .ignoresSafeArea()
                .opacity(isHome || code.running || code.starting != nil ? 1 : 0)
                .animation(.smooth(duration: 0.8), value: code.running)
            if isHome {
                CodeHomeView(code: code)
                    .padding(.bottom, barHeight)
                    .transition(.opacity)
            } else {
                thread
            }
        }
        .animation(.smooth(duration: 0.3), value: isHome)
        .overlay(alignment: .bottom) { bottomBar }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        // A tap when the agent finishes and waits for you.
        .sensoryFeedback(.success, trigger: code.running) { was, now in settings.haptics && was && !now }
        .alert("Rename session", isPresented: $renaming) {
            TextField("Title", text: $renameText)
            Button("Cancel", role: .cancel) {}
            Button("Save") { if let id = code.openId { code.rename(id, to: renameText) } }
        }
        .confirmationDialog("Delete this session?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { if let id = code.openId { code.delete(id) } }
        } message: {
            Text("Its history is removed from the PC. Files it changed stay as they are.")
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
        if code.openId == nil {
            ToolbarItem(placement: .topBarLeading) {
                CodeFolderMenu(code: code)
            }
        } else {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(code.openTitle)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                    Text(code.displayPath(code.openFolder))
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.head)
                }
                .frame(maxWidth: 220)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    code.newSession()
                    draft = ""
                } label: { Image(systemName: "square.and.pencil") }
                    .accessibilityLabel("New Code session")
                    .accessibilityIdentifier("toolbar.newCode")
                Menu {
                    if let meta = code.meta {
                        Section(meta.model ?? "Model") {
                            if let used = meta.promptTokens, used > 0 {
                                Text("\(used.formatted()) of \(code.contextLimit.formatted()) tokens of context in use")
                            }
                            Text("Started in \(code.displayPath(meta.startCwd ?? meta.cwd))")
                        }
                    }
                    Button {
                        UIPasteboard.general.string = code.openFolder
                    } label: { Label("Copy folder path", systemImage: "doc.on.doc") }
                    Button {
                        renameText = code.openTitle
                        renaming = true
                    } label: { Label("Rename", systemImage: "pencil") }
                    if code.running {
                        Button(role: .destructive) { code.stop() } label: { Label("Stop", systemImage: "stop.circle") }
                    }
                    Divider()
                    Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
                } label: { Image(systemName: "ellipsis") }
                    .accessibilityLabel("Session options")
            }
        }
    }

    // MARK: Thread

    private var thread: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    let items = code.items
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        CodeItemView(item: item, live: code.running)
                            .equatable()
                            .padding(.top, Self.gap(item, after: index > 0 ? items[index - 1] : nil))
                            .id(item.id)
                    }
                    ForEach(code.pending) { p in
                        CodeUserBubble(text: p.text, queued: p.queued)
                            .padding(.top, Self.userGap)
                            .id(p.id)
                            .transition(.opacity.combined(with: .move(edge: .bottom)))
                    }
                    // A new session's first message, while the PC sets the session up.
                    if let first = code.starting {
                        CodeUserBubble(text: first.text, queued: false)
                            .padding(.top, 12)
                            .id(first.id)
                        CodeWorkingRow(activity: .waiting)
                            .padding(.top, 22)
                            .transition(.opacity)
                    } else if code.activity != .idle && code.activity != .tool {
                        CodeWorkingRow(activity: code.activity)
                            .padding(.top, 22)
                            .transition(.opacity)
                    }
                    Color.clear.frame(height: 24).id("bottom")
                }
                .frame(maxWidth: 740)
                .padding(.horizontal, 20)
                .frame(maxWidth: .infinity)
                .animation(.smooth(duration: 0.25), value: code.activity)
                .animation(.smooth(duration: 0.25), value: code.pending)
            }
            .overlay {
                if code.loadingSession && code.items.isEmpty { ThinkingMark(size: 32) }
            }
            .safeAreaPadding(.bottom, barHeight)
            // Fades out just above the floating bar, as the chat thread does.
            .mask {
                GeometryReader { geo in
                    let fadeEnd = barTop - geo.frame(in: .global).minY + 10
                    VStack(spacing: 0) {
                        Color.black
                        LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom)
                            .frame(height: 34)
                        Color.clear
                            .frame(height: max(0, geo.size.height - fadeEnd))
                    }
                }
                .ignoresSafeArea()
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .scrollDismissesKeyboard(.interactively)
            .scrollEdgeEffectStyle(.soft, for: .all)
            .onScrollGeometryChange(for: Bool.self) { geo in
                geo.contentSize.height + geo.contentInsets.bottom - geo.visibleRect.maxY > 160
            } action: { _, away in
                withAnimation(.snappy(duration: 0.25)) { awayFromBottom = away }
            }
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
            // Follow the work as it comes in, unless you've scrolled up to read.
            .onChange(of: code.items.count) { _, _ in
                if !awayFromBottom { follow(proxy) }
            }
            .onChange(of: code.items.last) { _, _ in
                if !awayFromBottom { follow(proxy) }
            }
            .onChange(of: code.pending.count) { old, new in
                if new > old { follow(proxy) }
            }
            .onChange(of: code.loadingSession) { _, loading in
                if !loading { land(proxy) }
            }
            .onAppear {
                if !code.loadingSession { land(proxy) }
            }
        }
    }

    private func follow(_ proxy: ScrollViewProxy) {
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(40))
            withAnimation(.smooth(duration: 0.35)) { proxy.scrollTo("bottom", anchor: .bottom) }
        }
    }

    /// Opening a session lands on its end; again a moment later, once the lazy rows above have their real heights.
    private func land(_ proxy: ScrollViewProxy) {
        Task { @MainActor in
            for delay in [30, 300] {
                try? await Task.sleep(for: .milliseconds(delay))
                proxy.scrollTo("bottom", anchor: .bottom)
            }
        }
    }

    private static let userGap: CGFloat = 36

    private static func gap(_ item: CodeItem, after previous: CodeItem?) -> CGFloat {
        guard let previous else { return 12 }
        switch (item.content, previous.content) {
        case (.user, _): return userGap
        case (.tool, .tool): return 10
        case (.tool, _): return 18
        case (.reply, _): return 22
        default: return 16
        }
    }

    // MARK: Bottom bar

    private var bottomBar: some View {
        VStack(spacing: 10) {
            if let error = code.sessionError {
                ErrorBanner(text: error) { withAnimation(.smooth) { code.sessionError = nil } }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if code.needsSignIn {
                Button { code.requestSignIn() } label: {
                    Label("Sign in with Cloudflare", systemImage: "lock.shield")
                        .font(.subheadline.weight(.semibold))
                        .padding(.vertical, 2)
                }
                .buttonStyle(.glassProminent)
                .tint(Look.ember)
                .controlSize(.large)
                .transition(.opacity)
            }
            if code.todos.contains(where: \.isOpen) {
                CodeTodoCard(todos: code.todos)
                    .padding(.horizontal, 12)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            CodeComposer(text: $draft, running: code.running, enabled: !code.needsSignIn && !code.loadingSession && code.starting == nil) { text in
                // From a new session's window the first message creates the session, as in a new chat.
                if code.openId == nil { Task { await code.start(text) } } else { Task { await code.send(text) } }
            } stop: {
                code.stop()
            }
        }
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
        .animation(Look.morph, value: code.todos.contains(where: \.isOpen))
        .animation(Look.morph, value: code.needsSignIn)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
            barHeight = frame.height
            barTop = frame.minY
        }
    }
}

/// One row of a session. Equatable, so a new event only redraws the rows it changed.
struct CodeItemView: View, Equatable {
    let item: CodeItem
    /// Whether the session is running (a tool without a result is still working only then).
    let live: Bool

    static func == (a: CodeItemView, b: CodeItemView) -> Bool {
        a.item == b.item && a.toolLive == b.toolLive
    }

    private var toolLive: Bool {
        if case .tool(let call) = item.content { return live && call.result == nil }
        return false
    }

    var body: some View {
        switch item.content {
        case .user(let text):
            CodeUserBubble(text: text, queued: false)
        case let .reply(text, thinking, ms):
            CodeReplyView(text: text, thinking: thinking, ms: ms, arrived: item.arrived)
        case .tool(let call):
            CodeToolRow(call: call, live: toolLive)
                .transition(.opacity)
        case .error(let message):
            CodeNotice(icon: "exclamationmark.triangle", text: message, tint: Look.ember)
        case .stopped:
            CodeNotice(icon: "stop.circle", text: "Stopped")
        case .compacted(let summary):
            CodeCompactedNotice(summary: summary)
        }
    }
}

/// Your message, in the chat's soft bubble on the right. A message sent while the agent is busy waits in
/// its queue until the current task is done.
struct CodeUserBubble: View {
    let text: String
    let queued: Bool

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            CollapsibleText(text: text)
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .background(Look.bubble, in: .rect(cornerRadius: 24, style: .continuous))
                .contextMenu {
                    Button { UIPasteboard.general.string = text } label: { Label("Copy", systemImage: "doc.on.doc") }
                }
            if queued {
                Label("Queued for when this task is done", systemImage: "clock")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 52)
    }
}

/// A finished model step: its reasoning folded ("Thought for 3 s") and the reply in the chat's typography.
/// A reply that just arrived sweeps in from the top, like a chat reply.
struct CodeReplyView: View {
    let text: String
    let thinking: String?
    let ms: Double
    let arrived: Date?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let thinking, !thinking.isEmpty {
                ThinkingView(text: thinking, ms: ms, live: false)
            }
            if !text.isEmpty {
                MarkdownBody(text: text, sources: [], streaming: false)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(SweepIn(arrived: arrived))
    }
}

/// The chat's reveal for content that just arrived: a fast top-down wipe behind a soft edge.
struct SweepIn: ViewModifier {
    let arrived: Date?
    @State private var height: CGFloat = 0
    @State private var finished = false

    private let band: CGFloat = 170
    private var speed: CGFloat { max(1700, height / 0.8) }

    func body(content: Content) -> some View {
        let start = arrived ?? .distantPast
        let active = !finished && Date().timeIntervalSince(start) < 2
        TimelineView(.animation(minimumInterval: nil, paused: !active)) { context in
            let front = CGFloat(context.date.timeIntervalSince(start)) * speed
            content
                .mask(alignment: .top) {
                    if active { SweepMask(front: front, band: band) } else { Rectangle() }
                }
                .onChange(of: active && height > 0 && front > height + band) { _, done in
                    if done { finished = true }
                }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
    }
}

/// While the model works between tools: the three-dot mark and what it's doing.
struct CodeWorkingRow: View {
    let activity: CodeStore.Activity

    private var label: String {
        switch activity {
        case .thinking: return "Thinking"
        case .writing: return "Writing"
        default: return "Working on it"
        }
    }

    var body: some View {
        HStack(spacing: 10) {
            ThinkingMark(size: 22)
            ShimmerText(text: label)
                .id(label)
                .transition(.opacity)
        }
        .font(.body)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(label)
    }
}

/// The agent's to-do list, pinned over the composer while it has open items: the current step and a count,
/// opening to the whole list.
struct CodeTodoCard: View {
    let todos: [CodeTodo]
    @State private var open = false

    private var current: CodeTodo? { todos.first { $0.status == "in_progress" } ?? todos.first(where: \.isOpen) }
    private var done: Int { todos.filter { !$0.isOpen }.count }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(Look.morph) { open.toggle() }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "checklist")
                        .foregroundStyle(.secondary)
                    Text(open ? "To-do list" : current?.content ?? "To-do list")
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Text("\(done) of \(todos.count)")
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(.secondary)
                    Image(systemName: "chevron.up")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .font(.subheadline.weight(.medium))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("To-do list, \(done) of \(todos.count) done" + (current.map { ", now: \($0.content)" } ?? ""))

            if open {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(todos.enumerated()), id: \.offset) { _, todo in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Image(systemName: icon(todo))
                                .foregroundStyle(todo.status == "in_progress" ? AnyShapeStyle(Look.ember) : AnyShapeStyle(.secondary))
                                .frame(width: 18)
                            Text(todo.content)
                                .strikethrough(!todo.isOpen)
                                .foregroundStyle(todo.isOpen ? .primary : .secondary)
                        }
                        .font(.subheadline)
                    }
                }
                .transition(.opacity)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22, style: .continuous))
    }

    private func icon(_ todo: CodeTodo) -> String {
        switch todo.status {
        case "completed": return "checkmark.circle.fill"
        case "in_progress": return "circle.dashed.inset.filled"
        default: return "circle"
        }
    }
}

/// The session's composer: the chat's wide glass card with the text across the full width, dictation, and
/// one ember action that sends (or queues, while the agent works) and turns into Stop while it runs.
struct CodeComposer: View {
    @Binding var text: String
    let running: Bool
    var enabled = true
    var send: (String) -> Void
    var stop: () -> Void
    @Environment(\.api) private var api
    @Environment(SettingsStore.self) private var settings
    @State private var dictation = Dictation()
    @State private var notice: String?
    @State private var fieldID = 0
    @FocusState private var focused: Bool
    @Namespace private var glass

    private var canSend: Bool { enabled && !text.trimmed.isEmpty }

    private var action: (symbol: String, label: String) {
        if canSend { return ("arrow.up", running ? "Queue message" : "Send") }
        if running { return ("stop.fill", "Stop") }
        return ("arrow.up", "Send")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice {
                Text(notice)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 20)
            }
            GlassEffectContainer(spacing: 16) {
                card.glassEffectID("center", in: glass)
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
        .onChange(of: dictation.problem) { _, problem in
            if let problem { notice = problem }
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            if dictation.isActive {
                DictationTranscript(dictation: dictation)
                    .padding(.horizontal, 18)
                    .padding(.top, 16)
                    .padding(.bottom, 8)
                DictationControls(dictation: dictation)
                    .padding(.horizontal, 8)
                    .padding(.bottom, 8)
            } else {
                composerField
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect(cornerRadius: 28, style: .continuous))
        .onTapGesture { focused = true }
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 28, style: .continuous))
        .animation(.smooth(duration: 0.25), value: dictation.isActive)
    }

    @ViewBuilder private var composerField: some View {
        TextField(running ? "Queue a follow-up" : "Tell Redstone Code what to do", text: $text, axis: .vertical)
            .font(.body)
            .lineLimit(1...8)
            .id(fieldID)
            .focused($focused)
            .padding(.horizontal, 18)
            .padding(.top, 16)
            .padding(.bottom, 4)
            .accessibilityLabel("Message")
        HStack(spacing: 4) {
            Spacer(minLength: 0)
            micButton
            if running && canSend {
                Button(action: stop) {
                    Image(systemName: "stop.fill")
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(.primary)
                        .frame(width: 40, height: 40)
                        .background(.primary.opacity(0.07), in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(PressScale())
                .accessibilityLabel("Stop")
                .transition(.scale.combined(with: .opacity))
            }
            actionButton
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 8)
        .animation(.snappy(duration: 0.25), value: running && canSend)
    }

    private var micButton: some View {
        Button {
            guard !dictation.isActive else { return }
            // Whatever is typed stays, and the dictated text goes after it. Code sessions aren't chats, so the
            // clean-up runs on the default chat model without a conversation.
            focused = false
            let binding = $text
            let turn = settings.turnSettings(model: nil, modelName: settings.defaultModel)
            Task {
                let problem = await dictation.start(api: api, conversationId: nil, settings: turn, base: text.trimmed) { binding.wrappedValue = $0 }
                if let problem { notice = problem }
            }
        } label: {
            DictationIcon(dictation: dictation)
        }
        .buttonStyle(.plain)
        .disabled(dictation.phase == .finishing)
        .accessibilityLabel(dictation.buttonLabel)
    }

    private var actionButton: some View {
        Button(action: primary) {
            Image(systemName: action.symbol)
                .font(.system(size: 17, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 40, height: 40)
                .background(Look.ember, in: Circle())
                .contentTransition(.symbolEffect(.replace))
                .contentShape(Circle())
        }
        .buttonStyle(PressScale())
        .opacity(canSend || running ? 1 : 0.45)
        .disabled(!canSend && !running)
        .animation(.snappy(duration: 0.25), value: action.symbol)
        .accessibilityLabel(action.label)
        .accessibilityIdentifier("code.action")
        .keyboardShortcut(.return, modifiers: .command)
    }

    private func primary() {
        if canSend {
            dictation.cancel()
            let message = text
            focused = false
            text = ""
            fieldID += 1
            notice = nil
            send(message)
        } else if running {
            stop()
        }
    }
}
