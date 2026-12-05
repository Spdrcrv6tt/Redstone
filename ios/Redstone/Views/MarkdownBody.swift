import MarkdownUI
import SwiftUI

/// Markdown split into top-level blocks. Finished blocks are equatable views, so while a reply streams
/// only the last block re-renders.
struct MarkdownBody: View {
    let text: String
    let sources: [Source]
    let streaming: Bool

    var body: some View {
        let blocks = MarkdownBlocks.split(text)
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                BlockView(text: MarkdownBlocks.linkCitations(block, count: sources.count), streaming: streaming && index == blocks.count - 1)
                    .equatable()
            }
        }
    }
}

private struct BlockView: View, Equatable {
    let text: String
    let streaming: Bool

    var body: some View {
        // The block style must sit inside the theme: the modifier closest to the view wins.
        Markdown(text)
            .markdownBlockStyle(\.codeBlock) { config in
                CodeBlockView(code: config.content, info: config.language, streaming: streaming)
            }
            .markdownTheme(.redstone)
            .textSelection(.enabled)
    }
}

enum MarkdownBlocks {
    /// Split at blank lines that are outside code fences and followed by a new top-level line.
    static func split(_ text: String) -> [String] {
        var blocks: [String] = []
        var current: [Substring] = []
        var fence: Substring? = nil
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        for (i, line) in lines.enumerated() {
            let trimmed = line.drop { $0 == " " }
            if let f = fence {
                current.append(line)
                if trimmed.hasPrefix(f) && trimmed.drop(while: { $0 == f.first }).allSatisfy({ $0 == " " }) { fence = nil }
                continue
            }
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                fence = trimmed.prefix { $0 == trimmed.first }
                current.append(line)
                continue
            }
            if line.trimmingCharacters(in: .whitespaces).isEmpty {
                let next = i + 1 < lines.count ? lines[i + 1] : ""
                let nextTopLevel = !next.isEmpty && next.first != " " && next.first != "\t"
                if nextTopLevel && !current.isEmpty {
                    blocks.append(current.joined(separator: "\n"))
                    current = []
                    continue
                }
            }
            current.append(line)
        }
        if !current.isEmpty { blocks.append(current.joined(separator: "\n")) }
        return blocks.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    /// "[3]" -> a tappable link to the reply's third source (outside inline code).
    static func linkCitations(_ block: String, count: Int) -> String {
        guard count > 0, block.contains("["), !block.hasPrefix("```"), !block.hasPrefix("~~~") else { return block }
        var out = ""
        var inCode = false
        var i = block.startIndex
        while i < block.endIndex {
            let c = block[i]
            if c == "`" { inCode.toggle() }
            if !inCode, c == "[", let close = block[i...].firstIndex(of: "]") {
                let inner = block[block.index(after: i)..<close]
                let after = block.index(after: close)
                let followedByLink = after < block.endIndex && (block[after] == "(" || block[after] == "[")
                if !followedByLink, (1...3).contains(inner.count), inner.allSatisfy(\.isNumber), let n = Int(inner), n >= 1, n <= count {
                    out += "[\\[\(n)\\]](redstone-cite://\(n))"
                    i = after
                    continue
                }
            }
            out.append(c)
            i = block.index(after: i)
        }
        return out
    }
}

extension Theme {
    static let redstone = Theme()
        .text {
            FontSize(17)
        }
        .code {
            FontFamilyVariant(.monospaced)
            FontSize(.em(0.88))
            BackgroundColor(Color(.tertiarySystemFill))
        }
        .link {
            ForegroundColor(Look.ember)
        }
        .strong {
            FontWeight(.semibold)
        }
        .heading1 { config in
            config.label
                .markdownMargin(top: 20, bottom: 8)
                .markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.4)) }
        }
        .heading2 { config in
            config.label
                .markdownMargin(top: 18, bottom: 6)
                .markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.22)) }
        }
        .heading3 { config in
            config.label
                .markdownMargin(top: 14, bottom: 4)
                .markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.08)) }
        }
        .paragraph { config in
            config.label
                .relativeLineSpacing(.em(0.22))
                .markdownMargin(top: 0, bottom: 10)
        }
        .listItem { config in
            config.label.markdownMargin(top: .em(0.2))
        }
        .blockquote { config in
            HStack(spacing: 0) {
                RoundedRectangle(cornerRadius: 2).fill(Color(.separator)).frame(width: 3)
                config.label.padding(.leading, 12).markdownTextStyle { ForegroundColor(.secondary) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .markdownMargin(top: 0, bottom: 10)
        }
        .table { config in
            ScrollView(.horizontal, showsIndicators: false) {
                config.label
                    .markdownTableBorderStyle(.init(color: Color(.separator)))
                    .markdownTableBackgroundStyle(.alternatingRows(Color.clear, Color(.secondarySystemBackground)))
            }
            .markdownMargin(top: 0, bottom: 12)
        }
        .tableCell { config in
            config.label
                .markdownTextStyle { if config.row == 0 { FontWeight(.semibold) } }
                .padding(.vertical, 6)
                .padding(.horizontal, 10)
        }
        .thematicBreak {
            Divider().markdownMargin(top: 16, bottom: 16)
        }
}
