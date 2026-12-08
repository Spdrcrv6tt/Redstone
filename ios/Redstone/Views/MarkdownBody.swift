import MarkdownUI
import SwiftUI

/// Markdown split into top-level blocks. Finished blocks are equatable views, so while a reply streams
/// only the last block re-renders.
struct MarkdownBody: View {
    let text: String
    let sources: [Source]
    let streaming: Bool

    var body: some View {
        let blocks = MarkdownBlocks.split(text).map(MarkdownBlocks.dropLocalImages).filter { !$0.isEmpty }
        VStack(alignment: .leading, spacing: 14) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                BlockView(text: MarkdownBlocks.linkCitations(block, sources: sources), streaming: streaming && index == blocks.count - 1)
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

    private static let localImage = try! NSRegularExpression(pattern: #"!\[[^\]\n]*\]\((?![a-zA-Z][a-zA-Z0-9+.-]*:)[^)\n]*\)"#)

    /// A reply sometimes embeds a file its script saved, like `![grate](grate.png)`: the picture is already shown
    /// under the reply, and the bare name can't load, so the embed is dropped (as the web app does). Images with a
    /// full address stay. Blocks with code in them are left alone.
    static func dropLocalImages(_ block: String) -> String {
        guard block.contains("!["), !block.contains("`"), !block.contains("~~~") else { return block }
        let range = NSRange(block.startIndex..., in: block)
        let out = localImage.stringByReplacingMatches(in: block, range: range, withTemplate: "")
        return out == block ? block : out.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// For text cut mid-stream: closes an unfinished `**bold**` or `` `code` `` in the last paragraph
    /// (outside code fences), so the partial text renders styled rather than showing the markers.
    static func closeOpenMarkers(_ text: String) -> String {
        let fences = text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { $0.drop { $0 == " " }.hasPrefix("```") }.count
        if fences % 2 == 1 { return text }
        let start = text.range(of: "\n\n", options: .backwards)?.upperBound ?? text.startIndex
        let tail = text[start...]
        var out = text
        if tail.filter({ $0 == "`" }).count % 2 == 1 { return out + "`" }
        if (tail.components(separatedBy: "**").count - 1) % 2 == 1 {
            if out.hasSuffix("**") {
                out.removeLast(2)
            } else {
                while out.last?.isWhitespace == true { out.removeLast() }
                if out.hasSuffix("*") { out.removeLast() }
                out += "**"
            }
        }
        return out
    }

    /// "[3]" -> a small source chip ("github") that opens the reply's third source, the way the Claude app
    /// marks its sources. A run like "[17][22]" becomes one chip, "marktechpost +1". Inline code is left alone.
    static func linkCitations(_ raw: String, sources: [Source]) -> String {
        let block = dropUnsourced(raw, count: sources.count)
        guard !sources.isEmpty, block.contains("["), !block.hasPrefix("```"), !block.hasPrefix("~~~") else { return block }
        var out = ""
        var i = block.startIndex
        while i < block.endIndex {
            let c = block[i]
            if c == "`" {
                let end = codeSkip(in: block, at: i)
                out += block[i..<end]
                i = end
                continue
            }
            if c == "[" {
                var numbers: [Int] = []
                var j = i
                while j < block.endIndex, block[j] == "[", let n = citation(in: block, at: j, count: sources.count) {
                    numbers.append(n.number)
                    j = n.end
                }
                if let first = numbers.first {
                    let more = Set(numbers).count - 1
                    let label = sourceName(sources[first - 1]) + (more > 0 ? " +\(more)" : "")
                    out += "[\u{00A0}\(label)\u{00A0}](redstone-cite://\(first))"
                    i = j
                    continue
                }
            }
            out.append(c)
            i = block.index(after: i)
        }
        return out
    }

    /// "[4]" with no source behind it, written the way citations are (after a space or punctuation), means the
    /// reply cited without searching: dropped, with the space before it. One glued to a word (arr[3]) stays, and
    /// so does a reference definition ("[1]: https://...").
    static func dropUnsourced(_ block: String, count: Int) -> String {
        guard block.contains("["), !block.hasPrefix("```"), !block.hasPrefix("~~~") else { return block }
        var out = ""
        var justDropped = false
        // In m[2][3] the second index is glued too: it starts where a kept, glued one ended.
        var gluedEnd: String.Index? = nil
        var i = block.startIndex
        while i < block.endIndex {
            let c = block[i]
            if c == "`" {
                let end = codeSkip(in: block, at: i)
                out += block[i..<end]
                i = end
                justDropped = false
                continue
            }
            if c == "[", let n = citation(in: block, at: i, count: 999), n.end == block.endIndex || block[n.end] != ":" {
                let glued = i == gluedEnd || (!justDropped && (out.last.map { $0.isLetter || $0.isNumber || $0 == "_" } ?? false))
                if glued {
                    gluedEnd = n.end
                } else if n.number > count {
                    if out.last == " " { out.removeLast() }
                    i = n.end
                    justDropped = true
                    continue
                }
            }
            justDropped = false
            out.append(c)
            i = block.index(after: i)
        }
        return out
    }

    /// Where text starting with backticks at `start` stops being code: just past the closing run of as many
    /// backticks; at the end of the block for a fence that never closes (three or more, as while it streams, or
    /// inside a list item); just past the run when a shorter run never closes (then it's literal backticks).
    static func codeSkip(in block: String, at start: String.Index) -> String.Index {
        var runEnd = start
        while runEnd < block.endIndex, block[runEnd] == "`" { runEnd = block.index(after: runEnd) }
        let length = block.distance(from: start, to: runEnd)
        var j = runEnd
        while j < block.endIndex {
            guard block[j] == "`" else { j = block.index(after: j); continue }
            var k = j
            while k < block.endIndex, block[k] == "`" { k = block.index(after: k) }
            if block.distance(from: j, to: k) == length { return k }
            j = k
        }
        return length >= 3 ? block.endIndex : runEnd
    }

    /// A citation "[n]" starting at `start` (not a markdown link), with the index just past it.
    private static func citation(in block: String, at start: String.Index, count: Int) -> (number: Int, end: String.Index)? {
        guard let close = block[start...].firstIndex(of: "]") else { return nil }
        let inner = block[block.index(after: start)..<close]
        let after = block.index(after: close)
        if after < block.endIndex, block[after] == "(" { return nil }
        guard (1...3).contains(inner.count), inner.allSatisfy(\.isNumber), let n = Int(inner), n >= 1, n <= count else { return nil }
        return (n, after)
    }

    /// "www.marktechpost.com" -> "marktechpost"; "bbc.co.uk" -> "bbc".
    static func sourceName(_ source: Source) -> String {
        let parts = source.host.split(separator: ".").map(String.init)
        guard parts.count >= 2 else { return source.host }
        var name = parts[parts.count - 2]
        if parts.count >= 3, ["co", "com", "org", "net", "gov", "ac", "edu"].contains(name) { name = parts[parts.count - 3] }
        return name
    }
}

extension Theme {
    /// Replies read like the Claude app's: a serif at a comfortable size with open line spacing, warm
    /// text on the gray page, and sources as small gray chips.
    static let redstone = Theme()
        .text {
            FontFamily(.system(.serif))
            FontSize(18)
            ForegroundColor(Look.prose)
        }
        .code {
            FontFamily(.system(.monospaced))
            FontSize(.em(0.84))
            BackgroundColor(Look.card)
        }
        .link {
            FontFamily(.system(.default))
            FontSize(.em(0.74))
            ForegroundColor(Look.chipText)
            BackgroundColor(Look.chip)
        }
        .strong {
            FontWeight(.semibold)
        }
        .heading1 { config in
            config.label
                .markdownMargin(top: 26, bottom: 10)
                .markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.4)) }
        }
        .heading2 { config in
            config.label
                .markdownMargin(top: 24, bottom: 8)
                .markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.24)) }
        }
        .heading3 { config in
            config.label
                .markdownMargin(top: 18, bottom: 6)
                .markdownTextStyle { FontWeight(.semibold); FontSize(.em(1.1)) }
        }
        .paragraph { config in
            config.label
                .relativeLineSpacing(.em(0.36))
                .markdownMargin(top: 0, bottom: 14)
        }
        .listItem { config in
            config.label.markdownMargin(top: .em(0.5))
        }
        .blockquote { config in
            HStack(spacing: 0) {
                RoundedRectangle(cornerRadius: 2).fill(Look.hairline).frame(width: 3)
                config.label.padding(.leading, 14).markdownTextStyle { ForegroundColor(.secondary) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .markdownMargin(top: 0, bottom: 14)
        }
        .table { config in
            ScrollView(.horizontal, showsIndicators: false) {
                config.label
                    .markdownTableBorderStyle(.init(color: Look.hairline))
                    .markdownTableBackgroundStyle(.alternatingRows(Color.clear, Look.card))
            }
            .markdownMargin(top: 0, bottom: 14)
        }
        .tableCell { config in
            config.label
                .markdownTextStyle { if config.row == 0 { FontWeight(.semibold) } }
                .padding(.vertical, 7)
                .padding(.horizontal, 10)
        }
        .thematicBreak {
            Divider().overlay(Look.hairline).markdownMargin(top: 18, bottom: 18)
        }
}
