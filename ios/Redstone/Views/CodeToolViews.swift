import SwiftUI

/// How a tool call reads in one line: an icon, a verb and what it acted on.
struct CodeToolSummary: Equatable, Sendable {
    var icon: String
    var verb: String
    var target: String
    /// Commands, paths and patterns are set in monospace; plain phrases aren't.
    var monospaced: Bool

    init(_ call: CodeToolCall, running: Bool) {
        let done = !running
        func file(_ key: String = "path") -> String {
            let p = call.meta("path")?.string ?? call.arg(key) ?? ""
            return p.isEmpty ? "a file" : CodePaths.fileName(p)
        }
        func firstLine(_ s: String?) -> String {
            (s ?? "").split(whereSeparator: \.isNewline).first.map { String($0).trimmingCharacters(in: .whitespaces) } ?? ""
        }
        switch call.name {
        case "bash", "powershell":
            icon = "terminal"
            verb = done ? "Ran" : "Running"
            target = firstLine(call.arg("command"))
            monospaced = true
        case "read":
            icon = "doc.text"
            verb = done ? "Read" : "Reading"
            target = file()
            monospaced = true
        case "write":
            let created = call.meta("created")?.bool == true
            icon = "doc.badge.plus"
            verb = done ? (created ? "Created" : "Wrote") : "Writing"
            target = file()
            monospaced = true
        case "edit":
            icon = "pencil"
            verb = done ? "Edited" : "Editing"
            target = file()
            monospaced = true
        case "grep":
            icon = "text.magnifyingglass"
            verb = done ? "Searched for" : "Searching for"
            target = call.arg("pattern") ?? ""
            monospaced = true
        case "glob":
            icon = "folder"
            verb = done ? "Listed" : "Listing"
            target = call.arg("pattern") ?? ""
            monospaced = true
        case "todo_write":
            icon = "checklist"
            verb = done ? "Updated the to-do list" : "Updating the to-do list"
            target = ""
            monospaced = false
        case "web_fetch":
            icon = "globe"
            verb = done ? "Fetched" : "Fetching"
            let url = call.arg("url") ?? ""
            target = URL(string: url)?.host() ?? url
            monospaced = false
        default:
            icon = "wrench.and.screwdriver"
            verb = done ? "Used" : "Using"
            target = call.name
            monospaced = true
        }
    }

    var text: String { target.isEmpty ? verb : "\(verb) \(target)" }
}

/// What an edit or write changed, from the result's details (nil for other tools or older events without them).
struct CodeDiffSource: Hashable, Sendable {
    var old: String
    var new: String
    var start: Int

    init?(_ call: CodeToolCall) {
        guard call.result?.ok == true else { return nil }
        switch call.name {
        case "edit":
            guard let old = call.meta("old")?.string, let new = call.meta("new")?.string else { return nil }
            self.old = old
            self.new = new
            start = max(1, call.meta("line")?.int ?? 1)
        case "write":
            guard let after = call.meta("after")?.string else { return nil }
            old = call.meta("before")?.string ?? ""
            new = after
            start = 1
        default:
            return nil
        }
    }
}

/// One tool call: an icon by tool, a one-line summary, a spinner until its result, red if it failed.
/// Tap to open its output, or the diff for a write or edit.
struct CodeToolRow: View, Equatable {
    let call: CodeToolCall
    /// The session is running and this call has no result yet.
    let live: Bool
    @State private var open = false
    @State private var diff: [DiffLine]?

    static func == (a: CodeToolRow, b: CodeToolRow) -> Bool { a.call == b.call && a.live == b.live }

    private var summary: CodeToolSummary { CodeToolSummary(call, running: live) }
    private var failed: Bool { call.result?.ok == false }
    /// No result, and the session isn't running any more (stopped, or the agent restarted).
    private var cutShort: Bool { call.result == nil && !live }
    private var diffSource: CodeDiffSource? { CodeDiffSource(call) }

    private var canOpen: Bool {
        guard let result = call.result, call.name != "todo_write" else { return false }
        return diffSource != nil || !result.output.isEmpty
    }

    private var badge: String? {
        if let diff {
            let c = LineDiff.counts(diff)
            return c.added + c.removed == 0 ? "no changes" : "+\(c.added) \u{2212}\(c.removed)"
        }
        if call.name == "bash" || call.name == "powershell", failed, let code = call.meta("exitCode")?.int { return "exit \(code)" }
        if call.name == "read", let lines = call.meta("lines")?.int { return "\(lines) lines" }
        if cutShort { return "didn't finish" }
        return nil
    }

    private var tint: Color { failed ? .red : .secondary }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 10) {
                    Group {
                        if live {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: failed ? "exclamationmark.triangle" : cutShort ? "stop.circle" : summary.icon)
                        }
                    }
                    .frame(width: 20)
                    .foregroundStyle(tint)
                    HStack(spacing: 6) {
                        Text(summary.verb).foregroundStyle(tint).layoutPriority(1)
                        if !summary.target.isEmpty {
                            Text(summary.target)
                                .font(summary.monospaced ? .subheadline.monospaced() : .subheadline)
                                .foregroundStyle(failed ? Color.red : Color.primary)
                                .truncationMode(.middle)
                        }
                        if let badge {
                            Text(badge).foregroundStyle(failed ? Color.red.opacity(0.8) : Color.secondary.opacity(0.8)).layoutPriority(1)
                        }
                    }
                    .lineLimit(1)
                    Spacer(minLength: 0)
                    if canOpen {
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                }
                .font(.subheadline)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canOpen)
            .accessibilityLabel(summary.text + (badge.map { ", \($0)" } ?? "") + (failed ? ", failed" : ""))
            .accessibilityHint(canOpen ? (open ? "Hides the details" : "Shows the details") : "")

            if open, let result = call.result {
                Group {
                    if diffSource != nil {
                        if let diff {
                            CodeDiffView(rows: LineDiff.fold(diff), path: call.meta("path")?.string)
                        } else {
                            ProgressView().frame(maxWidth: .infinity, minHeight: 60)
                        }
                    } else {
                        CodeOutputView(command: call.name == "bash" || call.name == "powershell" ? call.arg("command") : nil, output: result.output, failed: failed)
                    }
                }
                .padding(.leading, 30)
                .transition(.opacity)
            }
        }
        .task(id: diffSource) {
            guard let source = diffSource, diff == nil else { return }
            // Up to 40,000 characters a side: worked out off the main actor.
            diff = await Task.detached(priority: .userInitiated) {
                LineDiff.diff(old: source.old, new: source.new, startLine: source.start)
            }.value
        }
    }
}

/// A tool's output as the model saw it: monospace, scrolling both ways, capped in height.
struct CodeOutputView: View {
    var command: String?
    let output: String
    var failed = false

    var body: some View {
        ScrollView([.vertical, .horizontal]) {
            VStack(alignment: .leading, spacing: 8) {
                if let command, !command.isEmpty {
                    Text("$ " + command)
                        .foregroundStyle(.secondary)
                }
                Text(output.isEmpty ? "(no output)" : output)
                    .foregroundStyle(failed ? Color.red : Look.prose)
            }
            .font(.system(size: 12, design: .monospaced))
            .lineSpacing(2)
            .textSelection(.enabled)
            .fixedSize(horizontal: true, vertical: false)
            .padding(12)
        }
        .frame(maxHeight: 320)
        .background(Look.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Look.hairline, lineWidth: 0.5))
    }
}

/// A line diff: removed lines on red, added on green, long unchanged runs folded. Lines wrap rather than
/// scroll sideways, so the colors always span the full width.
struct CodeDiffView: View {
    let rows: [DiffRow]
    var path: String?

    private static let shown = 800

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if let path {
                    Text(path)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.head)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                }
                ForEach(Array(rows.prefix(Self.shown).enumerated()), id: \.offset) { _, row in
                    switch row {
                    case .line(let line): lineView(line)
                    case .skipped(let n): skipped(n)
                    }
                }
                if rows.count > Self.shown {
                    skipped(nil, text: "\(rows.count - Self.shown) more lines not shown")
                }
            }
            .padding(.bottom, 6)
        }
        .frame(maxHeight: 360)
        .background(Look.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Look.hairline, lineWidth: 0.5))
    }

    private func lineView(_ line: DiffLine) -> some View {
        let (sign, color): (String, Color) = switch line.kind {
        case .added: ("+", .green)
        case .removed: ("\u{2212}", .red)
        case .same: (" ", .clear)
        }
        return HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text((line.kind == .removed ? line.oldLine : line.newLine).map(String.init) ?? "")
                .foregroundStyle(.tertiary)
                .frame(width: 38, alignment: .trailing)
            Text(sign)
                .foregroundStyle(color)
                .frame(width: 20)
            Text(line.text.isEmpty ? " " : line.text)
                .foregroundStyle(Look.prose)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.system(size: 12, design: .monospaced))
        .padding(.vertical, 1.5)
        .padding(.trailing, 10)
        .background(color.opacity(line.kind == .same ? 0 : 0.13))
        .accessibilityElement(children: .combine)
        .accessibilityLabel((line.kind == .added ? "Added: " : line.kind == .removed ? "Removed: " : "") + line.text)
    }

    private func skipped(_ n: Int?, text: String? = nil) -> some View {
        Text(text ?? "\(n ?? 0) unchanged line\(n == 1 ? "" : "s")")
            .font(.caption)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 58)
            .padding(.vertical, 5)
            .background(Look.hairline.opacity(0.35))
    }
}

/// An error, a stop or a compaction in the session: a small line, not a message.
struct CodeNotice: View {
    let icon: String
    let text: String
    var tint: Color = .secondary

    var body: some View {
        Label {
            Text(text).textSelection(.enabled)
        } icon: {
            Image(systemName: icon)
        }
        .font(.footnote)
        .foregroundStyle(tint)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Older history was replaced by a summary to free context. The summary opens on tap.
struct CodeCompactedNotice: View {
    let summary: String
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "arrow.down.right.and.arrow.up.left")
                    Text("Earlier work was summarized to make room")
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                Text(summary)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .padding(.leading, 14)
                    .overlay(alignment: .leading) { Capsule().fill(Look.hairline).frame(width: 2) }
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
