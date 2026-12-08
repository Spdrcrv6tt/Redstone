import SwiftUI

struct MessageRow: View, Equatable {
    let message: Message
    let chat: ChatStore
    let isLast: Bool

    static func == (a: MessageRow, b: MessageRow) -> Bool { a.message == b.message && a.isLast == b.isLast }

    var body: some View {
        if message.isUser {
            UserBubble(message: message, chat: chat)
        } else {
            AssistantBody(message: message, streaming: false, chat: chat, isLast: isLast)
        }
    }
}

/// Your message: a soft, round bubble on the right; attachments sit above it.
struct UserBubble: View {
    let message: Message
    let chat: ChatStore
    @State private var editing = false
    @State private var draft = ""

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            if let attachments = message.attachments, !attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(attachments) { a in AttachmentThumb(attachment: a, pending: message.id.hasPrefix("pending-")) }
                    }
                }
                .frame(maxWidth: 320, alignment: .trailing)
                .defaultScrollAnchor(.trailing)
            }
            if !message.content.isEmpty {
                CollapsibleText(text: message.content)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                    .background(Look.bubble, in: .rect(cornerRadius: 24, style: .continuous))
                    .contextMenu {
                        Button { UIPasteboard.general.string = message.content } label: { Label("Copy", systemImage: "doc.on.doc") }
                        Button {
                            draft = message.content
                            editing = true
                        } label: { Label("Edit and send again", systemImage: "pencil") }
                            .disabled(chat.liveActive || message.id.hasPrefix("pending-"))
                    }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 52)
        .sheet(isPresented: $editing) {
            EditMessageSheet(text: $draft) { chat.edit(message.id, to: draft) }
        }
    }
}

/// Your message's text. Past about twelve lines it is clipped with a fade and "Show more", as the Claude
/// app does, so a long prompt doesn't push the reply off the screen.
struct CollapsibleText: View {
    let text: String
    @State private var expanded = false
    @State private var fullHeight: CGFloat = 0
    private var collapsedHeight: CGFloat { UIFont.preferredFont(forTextStyle: .body).lineHeight * 12 }
    private var long: Bool { fullHeight > collapsedHeight + 1 }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text)
                .font(.body)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                .frame(maxHeight: expanded ? nil : collapsedHeight, alignment: .top)
                .clipped()
                .mask {
                    if long && !expanded {
                        LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.86), .init(color: .clear, location: 1)],
                                       startPoint: .top, endPoint: .bottom)
                    } else {
                        Color.black
                    }
                }
            if long {
                Button(expanded ? "Show less" : "Show more") {
                    withAnimation(.snappy) { expanded.toggle() }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .buttonStyle(.plain)
            }
        }
    }
}

private struct AttachmentThumb: View {
    let attachment: Attachment
    let pending: Bool

    var body: some View {
        if attachment.isImage && !pending {
            RemoteImage(path: "api/attachments/\(attachment.id)", contentMode: .fill) { Look.bubble }
                .frame(width: 132, height: 132)
                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        } else {
            Label(attachment.path ?? attachment.name, systemImage: attachment.isImage ? "photo" : "doc.text")
                .font(.caption.monospaced())
                .lineLimit(1)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Look.bubble, in: Capsule())
        }
    }
}

private struct EditMessageSheet: View {
    @Binding var text: String
    var send: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .padding(.horizontal, 12)
                .navigationTitle("Edit message")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(role: .cancel) { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("Cancel")
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button {
                            send()
                            dismiss()
                        } label: { Image(systemName: "arrow.up") }
                            .tint(Look.ember)
                            .accessibilityLabel("Send")
                            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
        }
        .presentationDetents([.medium, .large])
    }
}

/// A reply: plain text on the canvas (no bubble). Reasoning and tools sit above it, a quiet row of
/// actions below it.
struct AssistantBody: View {
    let message: Message
    let streaming: Bool
    let chat: ChatStore
    var isLast = false
    @State private var safariURL: URL?
    @State private var shareItem: ShareText?
    @State private var copied = false

    private var thinking: String { message.thinking ?? "" }

    /// Before anything at all has arrived: the mark turns and the status shimmers.
    private var waiting: Bool {
        streaming && message.content.isEmpty && thinking.isEmpty && (message.images ?? []).isEmpty && (message.tools ?? []).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if waiting {
                HStack(spacing: 10) {
                    ThinkingMark(size: 22)
                    ShimmerText(text: message.status ?? "Working on it")
                }
                .font(.body)
                .transition(.opacity)
            }
            if !thinking.isEmpty {
                ThinkingView(text: thinking, ms: message.thinkingMs, live: streaming && message.content.isEmpty && message.thinkingMs == nil, status: streaming ? message.status : nil)
            }
            if let tools = message.tools, !tools.isEmpty {
                ToolActivityView(tools: tools) { safariURL = $0 }
            }
            if !message.content.isEmpty {
                MarkdownBody(text: message.content, sources: message.citationSources, streaming: streaming)
                    .environment(\.openURL, OpenURLAction { url in
                        if url.scheme == "redstone-cite", let n = Int(url.host() ?? ""), n >= 1, n <= message.citationSources.count,
                           let target = URL(string: message.citationSources[n - 1].url) {
                            safariURL = target
                        } else if url.scheme == "http" || url.scheme == "https" {
                            safariURL = url
                        } else {
                            return .systemAction
                        }
                        return .handled
                    })
            }
            let files = message.runFiles
            if !files.isEmpty {
                RunFilesView(files: files)
            }
            ForEach(message.images ?? []) { img in
                GeneratedImageView(image: img, messageId: message.id, chat: chat, live: streaming || chat.live?.message.id == message.id)
            }
            if let error = message.error {
                Label(error, systemImage: "exclamationmark.triangle")
                    .font(.subheadline)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Look.ember.opacity(0.1), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            if message.stopped == true && message.content.isEmpty && message.error == nil {
                Text("Stopped before the model answered.").font(.subheadline).foregroundStyle(.secondary)
            }
            if !streaming && !message.content.isEmpty { actions }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.smooth(duration: 0.3), value: waiting)
        .sheet(item: Binding(get: { safariURL.map { IdentifiedURL(url: $0) } }, set: { safariURL = $0?.url })) { item in
            SafariView(url: item.url).ignoresSafeArea()
        }
        .sheet(item: $shareItem) { item in ShareSheet(items: [item.text]) }
    }

    private var canContinue: Bool { isLast && (message.stats?.doneReason == "length" || message.stopped == true) }

    private var actions: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 6) {
                RowIconButton(systemImage: copied ? "checkmark" : "doc.on.doc", label: copied ? "Copied" : "Copy") {
                    UIPasteboard.general.string = message.content
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        copied = false
                    }
                }
                RowIconButton(systemImage: "square.and.arrow.up", label: "Share") { shareItem = ShareText(text: message.content) }
                RowIconButton(systemImage: Speaker.shared.speakingId == message.id ? "stop.circle" : "play",
                              label: Speaker.shared.speakingId == message.id ? "Stop reading" : "Read aloud") {
                    Speaker.shared.toggle(message.content, id: message.id)
                }
                if isLast {
                    RowIconButton(systemImage: "arrow.clockwise", label: "Regenerate") { chat.regenerate() }
                        .disabled(chat.liveActive)
                }
                if canContinue || message.stats != nil {
                    Menu {
                        if canContinue {
                            Button { Task { await chat.continueReply() } } label: { Label("Continue", systemImage: "arrow.forward") }
                        }
                        if let stats = message.stats {
                            Section(message.model ?? "Model") {
                                Text(stats.summary)
                            }
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 18, weight: .regular))
                            .frame(width: 42, height: 42)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("More")
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, -11)
            if isLast {
                Text("Redstone is AI and can make mistakes.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.top, -2)
    }
}
