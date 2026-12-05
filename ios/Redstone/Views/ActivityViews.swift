import SwiftUI

/// The model's reasoning, inline above the reply: while it thinks, the last lines stream past in a short
/// window that fades at the top; once it answers, it folds to "Thought for 4 s", which opens it again.
struct ThinkingView: View {
    let text: String
    let ms: Double?
    let live: Bool
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    if live {
                        ThinkingMark(size: 18)
                        ShimmerText(text: "Thinking")
                    } else {
                        Text("Thought for \(Self.duration(ms))")
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                }
                .font(.body)
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(live)
            .accessibilityLabel(live ? "Thinking" : open ? "Hide thinking" : "Show thinking, thought for \(Self.duration(ms))")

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
                    .frame(maxHeight: live ? 96 : 320)
                    .scrollDisabled(live)
                    .mask {
                        if live {
                            LinearGradient(colors: [.clear, .black, .black], startPoint: .top, endPoint: .init(x: 0.5, y: 0.45))
                        } else {
                            Color.black
                        }
                    }
                    .onChange(of: text) { _, _ in if live { proxy.scrollTo("end", anchor: .bottom) } }
                    .onAppear { if live { proxy.scrollTo("end", anchor: .bottom) } }
                }
                .padding(.leading, 14)
                .overlay(alignment: .leading) { Capsule().fill(Look.hairline).frame(width: 2) }
                .transition(.opacity)
            }
        }
        .animation(.smooth(duration: 0.3), value: live)
    }

    static func duration(_ ms: Double?) -> String {
        let s = max(1, Int(((ms ?? 0) / 1000).rounded()))
        return s >= 60 ? "\(s / 60) min \(s % 60) s" : "\(s) s"
    }
}

/// Web searches, pages read and photos found during a reply, folded into one line ("Searched the web"),
/// as the Claude app shows them; it opens to each search and its sources. Photos found stay in view.
struct ToolActivityView: View {
    let tools: [ToolEvent]
    var openURL: (URL) -> Void
    @State private var open = false

    private var running: Bool { tools.contains { $0.status == "running" } }

    private var summary: String {
        if let reading = tools.last(where: { $0.status == "running" && $0.name == "read_page" }) {
            return "Reading " + (URL(string: reading.label)?.host() ?? "a page")
        }
        if tools.allSatisfy({ $0.name == "image_search" }) { return running ? "Looking for photos" : "Looked for photos" }
        return running ? "Searching the web" : "Searched the web"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 10) {
                    if running {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "globe")
                    }
                    Text(summary)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .font(.body)
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(open ? "Hide searches" : summary)

            if open {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(tools) { ToolRow(tool: $0, openURL: openURL, showsImages: false) }
                }
                .padding(.leading, 4)
                .transition(.opacity)
            }
            ForEach(tools.filter { !($0.images ?? []).isEmpty }) { ToolImages(tool: $0, openURL: openURL) }
        }
    }
}

/// Photos an image search found, in a row.
private struct ToolImages: View {
    let tool: ToolEvent
    var openURL: (URL) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(tool.images ?? [], id: \.imageUrl) { img in
                    Button {
                        if let url = URL(string: img.sourceUrl) { openURL(url) }
                    } label: {
                        RemoteImage(path: img.thumbnailUrl, contentMode: .fill) { Color(.tertiarySystemFill) }
                            .frame(width: 150, height: 112)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .accessibilityLabel(img.title)
                }
            }
        }
    }
}

private struct ToolRow: View {
    let tool: ToolEvent
    var openURL: (URL) -> Void
    var showsImages = true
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

            if showsImages, let images = tool.images, !images.isEmpty {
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
