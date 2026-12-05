import SwiftUI

/// A fenced code block: language and file path, copy and full-screen view, horizontal scroll, highlighting.
struct CodeBlockView: View {
    let code: String
    let info: String?
    let streaming: Bool
    @State private var copied = false
    @State private var expanded = false

    private var fence: Fence { Fence(info: info, code: code) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(fence.label).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                if let path = fence.path {
                    Text(path).font(.caption.monospaced()).foregroundStyle(.tertiary).lineLimit(1).truncationMode(.head)
                }
                Spacer(minLength: 4)
                Button { expanded = true } label: { Image(systemName: "arrow.up.left.and.arrow.down.right") }
                    .accessibilityLabel("Open full screen")
                    .disabled(streaming)
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        copied = false
                    }
                } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc") }
                    .accessibilityLabel(copied ? "Copied" : "Copy code")
            }
            .font(.footnote)
            .buttonStyle(.plain)
            .padding(.horizontal, 12)
            .padding(.vertical, 9)

            ScrollView(.horizontal, showsIndicators: false) {
                Text(streaming ? AttributedString(code) : SyntaxHighlighter.highlight(code, language: fence.lang))
                    .font(.system(size: 13, design: .monospaced))
                    .lineSpacing(2)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(12)
            }
        }
        .background(Look.card)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Look.hairline, lineWidth: 0.5))
        .markdownMarginCompat(bottom: 12)
        .fullScreenCover(isPresented: $expanded) {
            CodeScreen(code: code, fence: fence)
        }
    }
}

/// Language and optional file path from a fence like ```ts src/lib/math.ts (mirrors src/lib/code.ts).
struct Fence {
    var lang: String
    var path: String?

    init(info: String?, code: String) {
        let parts = (info ?? "").split(separator: " ", omittingEmptySubsequences: true).map(String.init)
        var lang = parts.first ?? ""
        var path: String?
        if parts.count == 1, let colon = lang.firstIndex(of: ":") {
            path = String(lang[lang.index(after: colon)...])
            lang = String(lang[..<colon])
        }
        if path == nil, parts.count > 1 {
            let rest = parts.dropFirst().joined(separator: " ")
            if let range = rest.range(of: #"(?:title|file|filename|path)=["']?([^"'\s]+)"#, options: .regularExpression) {
                path = String(rest[range]).components(separatedBy: "=").last?.trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            } else if let first = parts.dropFirst().first, first.contains(".") || first.contains("/") {
                path = first
            }
        }
        if path == nil, let firstLine = code.split(separator: "\n", maxSplits: 1).first,
           let range = firstLine.range(of: #"(?:file(?:name)?|path)\s*[:=]\s*\S+"#, options: [.regularExpression, .caseInsensitive]) {
            path = firstLine[range].split(whereSeparator: { $0 == ":" || $0 == "=" }).last.map { $0.trimmingCharacters(in: .whitespaces) }
        }
        self.lang = Self.aliases[lang.lowercased()] ?? lang.lowercased()
        self.path = path
    }

    static let aliases: [String: String] = [
        "ts": "typescript", "tsx": "typescript", "js": "javascript", "jsx": "javascript", "mjs": "javascript", "py": "python",
        "rb": "ruby", "rs": "rust", "kt": "kotlin", "cs": "csharp", "c#": "csharp", "c++": "cpp", "hpp": "cpp", "h": "c",
        "sh": "shell", "bash": "shell", "zsh": "shell", "console": "shell", "ps1": "powershell", "pwsh": "powershell",
        "yml": "yaml", "md": "markdown", "golang": "go", "objc": "objectivec",
    ]

    static let names: [String: String] = [
        "typescript": "TypeScript", "javascript": "JavaScript", "python": "Python", "swift": "Swift", "rust": "Rust", "go": "Go",
        "shell": "Shell", "powershell": "PowerShell", "html": "HTML", "css": "CSS", "json": "JSON", "yaml": "YAML", "sql": "SQL",
        "cpp": "C++", "c": "C", "csharp": "C#", "java": "Java", "kotlin": "Kotlin", "ruby": "Ruby", "markdown": "Markdown", "diff": "Diff",
    ]

    var label: String {
        if let n = Self.names[lang] { return n }
        if !lang.isEmpty { return lang.count <= 4 ? lang.uppercased() : lang.capitalized }
        return "Text"
    }
}

private struct CodeScreen: View {
    let code: String
    let fence: Fence
    @Environment(\.dismiss) private var dismiss
    @State private var wrap = false

    var body: some View {
        NavigationStack {
            ScrollView(wrap ? .vertical : [.vertical, .horizontal]) {
                HStack(alignment: .top, spacing: 12) {
                    let count = code.split(separator: "\n", omittingEmptySubsequences: false).count
                    if !wrap {
                        Text((1...max(count, 1)).map(String.init).joined(separator: "\n"))
                            .foregroundStyle(.tertiary)
                            .multilineTextAlignment(.trailing)
                    }
                    Text(SyntaxHighlighter.highlight(code, language: fence.lang))
                        .textSelection(.enabled)
                        .fixedSize(horizontal: !wrap, vertical: false)
                }
                .font(.system(size: 13, design: .monospaced))
                .lineSpacing(2)
                .padding(16)
            }
            .navigationTitle(fence.path ?? fence.label)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                        .accessibilityLabel("Close")
                }
                ToolbarItemGroup(placement: .primaryAction) {
                    Button { wrap.toggle() } label: { Image(systemName: wrap ? "arrow.left.and.right.text.vertical" : "text.alignleft") }
                        .accessibilityLabel(wrap ? "Don't wrap lines" : "Wrap lines")
                    ShareLink(item: code) { Image(systemName: "square.and.arrow.up") }
                }
            }
        }
    }
}

private extension View {
    func markdownMarginCompat(bottom: CGFloat) -> some View { padding(.bottom, 0) }
}
