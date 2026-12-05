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

struct UserBubble: View {
    let message: Message
    let chat: ChatStore
    @State private var editing = false
    @State private var draft = ""

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if let attachments = message.attachments, !attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(attachments) { a in AttachmentThumb(attachment: a, pending: message.id.hasPrefix("pending-")) }
                    }
                }
                .frame(maxWidth: 320, alignment: .trailing)
            }
            if !message.content.isEmpty {
                Text(message.content)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color(.secondarySystemBackground), in: UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18, bottomTrailingRadius: 5, topTrailingRadius: 18))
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
        .padding(.leading, 48)
        .sheet(isPresented: $editing) {
            EditMessageSheet(text: $draft) {
                chat.edit(message.id, to: draft)
            }
        }
    }
}

private struct AttachmentThumb: View {
    let attachment: Attachment
    let pending: Bool

    var body: some View {
        if attachment.isImage && !pending {
            RemoteImage(path: "api/attachments/\(attachment.id)", contentMode: .fill) {
                Color(.tertiarySystemFill)
            }
            .frame(width: 120, height: 96)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        } else {
            Label(attachment.path ?? attachment.name, systemImage: attachment.isImage ? "photo" : "doc.text")
                .font(.caption.monospaced())
                .lineLimit(1)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10))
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
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Send") {
                            send()
                            dismiss()
                        }
                        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
        }
        .presentationDetents([.medium, .large])
    }
}

/// An assistant reply: reasoning, tool activity, the answer, images, and its actions.
struct AssistantBody: View {
    let message: Message
    let streaming: Bool
    let chat: ChatStore
    var isLast = false
    @State private var safariURL: URL?
    @State private var shareItem: ShareText?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let thinking = message.thinking, !thinking.isEmpty {
                ThinkingView(text: thinking, ms: message.thinkingMs, live: streaming && message.content.isEmpty)
            }
            if let tools = message.tools, !tools.isEmpty {
                ToolActivityView(tools: tools) { safariURL = $0 }
            }
            if streaming && message.content.isEmpty && (message.thinking ?? "").isEmpty && (message.tools ?? []).isEmpty && (message.images ?? []).isEmpty {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Waiting for the model").foregroundStyle(.secondary)
                }
                .font(.subheadline)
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
                    .foregroundStyle(.red)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
            }
            if message.stopped == true && message.content.isEmpty && message.error == nil {
                Text("Stopped before the model answered.").font(.subheadline).foregroundStyle(.secondary)
            }
            if !streaming {
                actions
            } else {
                Text(message.model ?? "").font(.caption).foregroundStyle(.tertiary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheet(item: Binding(get: { safariURL.map { IdentifiedURL(url: $0) } }, set: { safariURL = $0?.url })) { item in
            SafariView(url: item.url).ignoresSafeArea()
        }
        .sheet(item: $shareItem) { item in ShareSheet(items: [item.text]) }
    }

    @ViewBuilder private var actions: some View {
        HStack(spacing: 18) {
            if !message.content.isEmpty {
                Button { UIPasteboard.general.string = message.content } label: { Image(systemName: "doc.on.doc") }
                    .accessibilityLabel("Copy")
                Button { Speaker.shared.toggle(message.content, id: message.id) } label: {
                    Image(systemName: Speaker.shared.speakingId == message.id ? "stop.circle" : "speaker.wave.2")
                }
                .accessibilityLabel(Speaker.shared.speakingId == message.id ? "Stop reading" : "Read aloud")
                Button { shareItem = ShareText(text: message.content) } label: { Image(systemName: "square.and.arrow.up") }
                    .accessibilityLabel("Share")
            }
            if isLast && !message.content.isEmpty {
                Button { chat.regenerate() } label: { Image(systemName: "arrow.clockwise") }
                    .accessibilityLabel("Regenerate")
                    .disabled(chat.live != nil)
                if message.stats?.doneReason == "length" || message.stopped == true, !message.content.isEmpty {
                    Button("Continue") { Task { await chat.continueReply() } }.font(.subheadline)
                }
            }
            Spacer(minLength: 0)
            Text([message.model ?? "", message.stats?.summary ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
                .font(.caption2)
                .foregroundStyle(.tertiary)
                .lineLimit(1)
                .truncationMode(.head)
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .buttonStyle(.plain)
    }
}

struct IdentifiedURL: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}
