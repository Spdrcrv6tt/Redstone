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

/// Your message: a soft, very round bubble on the right; attachments sit above it.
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
                Text(message.content)
                    .font(.body)
                    .textSelection(.enabled)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 13)
                    .background(Look.bubble, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                    .contextMenu {
                        Button { UIPasteboard.general.string = message.content } label: { Label("Copy", systemImage: "doc.on.doc") }
                        Button {
                            draft = message.content
                            editing = true
                        } label: { Label("Edit and send again", systemImage: "pencil") }
                            .disabled(chat.live != nil || message.id.hasPrefix("pending-"))
                    }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 56)
        .sheet(isPresented: $editing) {
            EditMessageSheet(text: $draft) { chat.edit(message.id, to: draft) }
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
                        Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("Cancel")
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button {
                            send()
                            dismiss()
                        } label: { Image(systemName: "arrow.up") }
                            .accessibilityLabel("Send")
                            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
        }
        .presentationDetents([.medium, .large])
    }
}

/// A reply: plain text on the canvas (no bubble), reasoning and tools above it, a quiet action row below.
struct AssistantBody: View {
    let message: Message
    let streaming: Bool
    let chat: ChatStore
    var isLast = false
    @State private var safariURL: URL?
    @State private var shareItem: ShareText?
    @State private var copied = false
    @State private var showThinking = false

    /// Before the first words arrive: the mark turns and the status shimmers.
    private var working: Bool { streaming && message.content.isEmpty && (message.images ?? []).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if working {
                HStack(spacing: 10) {
                    ThinkingMark(size: 20)
                    ShimmerText(text: (message.thinking ?? "").isEmpty ? "Working on it" : "Thinking")
                }
                .font(.body)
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
            if !streaming { actions }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheet(item: Binding(get: { safariURL.map { IdentifiedURL(url: $0) } }, set: { safariURL = $0?.url })) { item in
            SafariView(url: item.url).ignoresSafeArea()
        }
        .sheet(item: $shareItem) { item in ShareSheet(items: [item.text]) }
        .sheet(isPresented: $showThinking) {
            ThinkingSheet(text: message.thinking ?? "", ms: message.thinkingMs)
        }
    }

    @ViewBuilder private var actions: some View {
        HStack(spacing: 24) {
            if isLast && !message.content.isEmpty {
                Button { chat.regenerate() } label: { Image(systemName: "arrow.clockwise") }
                    .accessibilityLabel("Regenerate")
                    .disabled(chat.live != nil)
            }
            if !message.content.isEmpty {
                Button {
                    UIPasteboard.general.string = message.content
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        copied = false
                    }
                } label: { Image(systemName: copied ? "checkmark" : "square.on.square") }
                    .accessibilityLabel(copied ? "Copied" : "Copy")
            }
            if !message.content.isEmpty {
                Menu {
                    Button { shareItem = ShareText(text: message.content) } label: { Label("Share", systemImage: "square.and.arrow.up") }
                    if let thinking = message.thinking, !thinking.isEmpty {
                        Button { showThinking = true } label: { Label("Show thinking", systemImage: "brain") }
                    }
                    if isLast, message.stats?.doneReason == "length" || message.stopped == true {
                        Button { Task { await chat.continueReply() } } label: { Label("Continue", systemImage: "arrow.forward") }
                    }
                    if let stats = message.stats {
                        Section("\(message.model ?? "Model")") {
                            Text(stats.summary)
                        }
                    }
                } label: { Image(systemName: "ellipsis") }
                    .accessibilityLabel("More")
            }
            Spacer(minLength: 0)
            if !message.content.isEmpty {
                Button { Speaker.shared.toggle(message.content, id: message.id) } label: {
                    Image(systemName: Speaker.shared.speakingId == message.id ? "stop.circle" : "speaker.wave.2")
                }
                .accessibilityLabel(Speaker.shared.speakingId == message.id ? "Stop reading" : "Read aloud")
            }
        }
        .font(.system(size: 17))
        .foregroundStyle(.secondary)
        .buttonStyle(.plain)
        .contentTransition(.symbolEffect(.replace))
    }
}

struct IdentifiedURL: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}
