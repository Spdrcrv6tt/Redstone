import SwiftUI

/// The model's reasoning: streams in a short scrolling box while it thinks, then folds to one line.
struct ThinkingView: View {
    let text: String
    let ms: Double?
    let live: Bool
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 6) {
                    if live {
                        ProgressView().controlSize(.mini)
                        Text("Thinking")
                    } else {
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
                        Text("Thought for \(Self.duration(ms))")
                    }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .disabled(live)

            if live || open {
                ScrollViewReader { proxy in
                    ScrollView {
                        Text(text)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                        Color.clear.frame(height: 1).id("end")
                    }
                    .frame(maxHeight: live ? 140 : 320)
                    .onChange(of: text) { _, _ in if live { proxy.scrollTo("end", anchor: .bottom) } }
                }
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(Color(.separator)).frame(width: 2) }
            }
        }
    }

    static func duration(_ ms: Double?) -> String {
        let s = max(1, Int(((ms ?? 0) / 1000).rounded()))
        return s >= 60 ? "\(s / 60) min \(s % 60) s" : "\(s) s"
    }
}

/// The model's reasoning for one reply, in a sheet (opened from the reply's More menu).
struct ThinkingSheet: View {
    let text: String
    let ms: Double?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                MarkdownBody(text: text, sources: [], streaming: false)
                    .padding(20)
            }
            .navigationTitle("Thought for \(ThinkingView.duration(ms))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("Close")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

/// Web searches, pages read and photos found during a reply.
struct ToolActivityView: View {
    let tools: [ToolEvent]
    var openURL: (URL) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(tools) { ToolRow(tool: $0, openURL: openURL) }
        }
    }
}

private struct ToolRow: View {
    let tool: ToolEvent
    var openURL: (URL) -> Void
    @State private var open = false

    private var icon: String {
        switch tool.name {
        case "read_page": return "doc.text.magnifyingglass"
        case "image_search": return "photo.on.rectangle"
        default: return "globe"
        }
    }

    private var text: String {
        let running = tool.status == "running"
        switch tool.name {
        case "read_page": return (running ? "Reading " : "Read ") + (URL(string: tool.label)?.host() ?? tool.label)
        case "image_search": return (running ? "Looking for photos of “" : "Found photos of “") + tool.label + "”"
        default: return (running ? "Searching for “" : "Searched for “") + tool.label + "”"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    if tool.status == "running" {
                        ProgressView().controlSize(.mini)
                    } else if tool.status == "error" {
                        Image(systemName: "exclamationmark.triangle").foregroundStyle(.red)
                    } else {
                        Image(systemName: icon)
                    }
                    Text(text).lineLimit(1)
                    if let count = tool.sources?.count, tool.status == "done", tool.name == "web_search" {
                        Text("\(count) result\(count == 1 ? "" : "s")").foregroundStyle(.tertiary)
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
                    }
                    if let error = tool.error, tool.status == "error" {
                        Text(error).foregroundStyle(.red).lineLimit(1)
                    }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .disabled((tool.sources ?? []).isEmpty)

            if open, let sources = tool.sources {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(sources.enumerated()), id: \.offset) { i, s in
                        Button {
                            if let url = URL(string: s.url) { openURL(url) }
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("\((tool.offset ?? 0) + i + 1)").font(.caption.monospacedDigit()).foregroundStyle(.tertiary).frame(width: 20, alignment: .trailing)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(s.title).font(.subheadline).foregroundStyle(.primary).lineLimit(1)
                                    Text(s.host).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.leading, 6)
            }

            if let images = tool.images, !images.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(images, id: \.imageUrl) { img in
                            Button {
                                if let url = URL(string: img.sourceUrl) { openURL(url) }
                            } label: {
                                RemoteImage(path: img.thumbnailUrl, contentMode: .fill) { Color(.tertiarySystemFill) }
                                    .frame(width: 150, height: 112)
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                            }
                            .accessibilityLabel(img.title)
                        }
                    }
                }
            }
        }
    }
}
