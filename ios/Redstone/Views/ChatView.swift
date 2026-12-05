import SwiftUI

struct ChatView: View {
    @Bindable var chat: ChatStore
    var showChats: () -> Void
    @Environment(Session.self) private var session
    @Environment(SettingsStore.self) private var settings
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var exportText: String?
    @State private var confirmDelete = false
    @State private var renaming = false
    @State private var renameText = ""

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 22) {
                    if chat.messages.isEmpty && chat.live == nil {
                        EmptyChat(chat: chat)
                    }
                    if chat.loadingConversation {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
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
                    Color.clear.frame(height: 4).id("bottom")
                }
                .frame(maxWidth: 760)
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: chat.sendCount) { _, _ in
                withAnimation(.easeOut(duration: 0.25)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .onChange(of: chat.selectedId) { _, _ in
                proxy.scrollTo("bottom", anchor: .bottom)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 6) {
                if let error = chat.error {
                    ErrorBanner(text: error) { chat.error = nil }
                }
                ComposerView(chat: chat)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                ModelMenu(chat: chat)
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                if sizeClass == .compact {
                    Button { chat.newChat() } label: { Image(systemName: "square.and.pencil") }
                        .accessibilityLabel("New chat")
                }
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
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .accessibilityLabel("Chat options")
                }
            }
        }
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

    private var lastAssistantId: String? {
        guard chat.live == nil, let last = chat.messages.last, !last.isUser else { return nil }
        return last.id
    }
}

struct ShareText: Identifiable {
    let text: String
    var id: Int { text.hashValue }
}

private struct EmptyChat: View {
    let chat: ChatStore
    @Environment(SettingsStore.self) private var settings

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            RedstoneMark().frame(width: 36, height: 36).padding(.bottom, 6)
            Text(greeting).font(.title.weight(.semibold))
            if let m = chat.currentModel {
                Text("\(m.name): \(m.details)").font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .padding(.top, 80)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var greeting: String {
        if let name = settings.shared.displayName, !name.isEmpty { return "What are we working on, \(name)?" }
        return "What are we working on?"
    }
}

struct ErrorBanner: View {
    let text: String
    var dismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.red)
            Text(text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
            Button(action: dismiss) { Image(systemName: "xmark").font(.footnote.weight(.semibold)) }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
        }
        .padding(12)
        .background(.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal, 12)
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
