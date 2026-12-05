import SwiftUI

/// The conversation screen: floating glass top bar, the thread (or the home greeting), floating composer.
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

    private var isHome: Bool { chat.messages.isEmpty && chat.live == nil && !chat.loadingConversation }

    var body: some View {
        NavigationStack {
            ZStack {
                Look.canvas.ignoresSafeArea()
                if isHome {
                    HomeView(chat: chat, composer: composer)
                } else {
                    thread
                    // While a reply is being written, the ember glow rises behind the composer.
                    EmberGlow(intensity: 0.55)
                        .frame(maxHeight: .infinity, alignment: .bottom)
                        .ignoresSafeArea()
                        .opacity(chat.live != nil || liveMode ? 1 : 0)
                        .animation(.smooth(duration: 0.8), value: chat.live != nil || liveMode)
                }
            }
            .safeAreaBar(edge: .bottom) {
                VStack(spacing: 8) {
                    if let error = chat.error {
                        ErrorBanner(text: error) { chat.error = nil }
                    }
                    if liveMode {
                        LiveBar(chat: chat) { withAnimation(.smooth) { liveMode = false } }
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else {
                        ComposerView(chat: chat, composer: composer) { withAnimation(.smooth) { liveMode = true } }
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
            }
            .toolbar { toolbar }
            .toolbarTitleDisplayMode(.inline)
            .navigationTitle("")
        }
        // Controls stay neutral, as in Gemini; the ember accent is kept for send, Live and links.
        .tint(Color.primary)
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

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if showsMenuButton {
            ToolbarItem(placement: .topBarLeading) {
                Button(action: openDrawer) { Image(systemName: "line.3.horizontal") }
                    .accessibilityLabel("Chats")
            }
        }
        ToolbarItem(placement: .topBarLeading) {
            Menu {
                ModelMenuItems(chat: chat)
            } label: {
                HStack(spacing: 4) {
                    Text(chat.currentModel.map(ModelNames.short) ?? chat.currentModelName)
                        .font(.headline.weight(.regular))
                        .lineLimit(1)
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                }
                .foregroundStyle(.primary)
            }
            .accessibilityLabel("Model: \(chat.currentModelName)")
        }
        .sharedBackgroundVisibility(.hidden)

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
                    Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
                } label: { Image(systemName: "ellipsis") }
                    .accessibilityLabel("Chat options")
            }
        }
    }

    private var thread: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 26) {
                    if chat.loadingConversation {
                        ThinkingMark(size: 26).frame(maxWidth: .infinity).padding(.top, 60)
                    }
                    ForEach(chat.messages) { m in
                        MessageRow(message: m, chat: chat, isLast: m.id == lastAssistantId)
                            .equatable()
                            .id(m.id)
                    }
                    if let live = chat.live {
                        AssistantBody(message: live.message, streaming: live.message.stats == nil && live.message.error == nil, chat: chat)
                            .id("live")
                    }
                    if lastAssistantId != nil {
                        Text("Redstone runs on your PC. Models can make mistakes, so check what matters.")
                            .font(.caption)
                            .foregroundStyle(.tertiary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, -12)
                    }
                    Color.clear.frame(height: 2).id("bottom")
                }
                .frame(maxWidth: 740)
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .scrollEdgeEffectStyle(.soft, for: .all)
            .onChange(of: chat.sendCount) { _, _ in
                withAnimation(.smooth(duration: 0.35)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .onChange(of: chat.selectedId) { _, _ in proxy.scrollTo("bottom", anchor: .bottom) }
        }
    }

    private var lastAssistantId: String? {
        guard chat.live == nil, let last = chat.messages.last, !last.isUser else { return nil }
        return last.id
    }
}

/// Short display names for model tags, the way assistant apps label their models.
enum ModelNames {
    static func short(_ m: ModelInfo) -> String {
        let base = m.name.split(separator: ":").first.map(String.init) ?? m.name
        let pretty = base.replacingOccurrences(of: "qwen", with: "Qwen").replacingOccurrences(of: "gemma", with: "Gemma")
            .replacingOccurrences(of: "llama", with: "Llama").replacingOccurrences(of: "deepseek", with: "DeepSeek")
        return m.parameterSize.isEmpty ? pretty : "\(pretty) \(m.parameterSize)"
    }
}

struct ShareText: Identifiable {
    let text: String
    var id: Int { text.hashValue }
}

struct ErrorBanner: View {
    let text: String
    var dismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Look.ember)
            Text(text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
            Button(action: dismiss) { Image(systemName: "xmark").font(.footnote.weight(.semibold)) }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
        }
        .padding(14)
        .glassEffect(.regular, in: .rect(cornerRadius: 20))
        .padding(.horizontal, 16)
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
