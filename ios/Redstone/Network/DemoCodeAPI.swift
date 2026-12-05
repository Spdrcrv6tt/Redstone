import Foundation

/// Canned Redstone Code sessions for UI tests, screenshots and previews (launch with `-demo`). One session is
/// mid-run when it opens and finishes a little later; messages sent in the demo get a short canned answer.
final class DemoCodeAPI: CodeAPI, Sendable {
    let baseURL = URL(string: "https://demo.redstone.local")!
    private let hub = DemoCodeHub()

    var hasAccessToken: Bool { true }
    func setAccessToken(_ token: String?) {}

    func status() async throws -> CodeHostStatus {
        CodeHostStatus(online: true, model: "qwen4:35b-a3b-64k", user: "John", home: DemoCodeHub.home)
    }

    func sessions() async throws -> [CodeMeta] { await hub.list() }

    func createSession(cwd: String?, text: String?) async throws -> CodeMeta {
        await hub.create(cwd: cwd, text: text)
    }

    func session(_ id: String) async throws -> (meta: CodeMeta, events: [CodeEvent]) {
        guard let s = await hub.get(id) else { throw APIError(message: "No such session.", status: 404) }
        return s
    }

    func send(_ id: String, text: String) async throws -> CodeMeta {
        guard let meta = await hub.send(id, text: text) else { throw APIError(message: "No such session.", status: 404) }
        return meta
    }

    func stop(_ id: String) async throws { await hub.stop(id) }

    func rename(_ id: String, title: String) async throws -> CodeMeta {
        guard let meta = await hub.rename(id, title: title) else { throw APIError(message: "No such session.", status: 404) }
        return meta
    }

    func delete(_ id: String) async throws { await hub.delete(id) }

    func events(_ id: String, from: Int) -> AsyncThrowingStream<CodeEvent, Error> {
        let hub = hub
        return AsyncThrowingStream { continuation in
            let key = UUID()
            Task { await hub.subscribe(id, from: from, key: key, continuation: continuation) }
            continuation.onTermination = { _ in Task { await hub.unsubscribe(id, key: key) } }
        }
    }
}

actor DemoCodeHub {
    static let home = #"C:\Users\John"#
    static let runningId = "5f0c2a9e-7d1b-4c3e-9a51-demo00000001"
    private static let project = #"D:\Projects\ledger-sync"#

    private var metas: [String: CodeMeta] = [:]
    private var logs: [String: [CodeEvent]] = [:]
    private var queues: [String: [String]] = [:]
    private var listeners: [String: [UUID: AsyncThrowingStream<CodeEvent, Error>.Continuation]] = [:]
    private var work: [String: Task<Void, Never>] = [:]
    private var finishing = false

    init() {
        let now = Date().timeIntervalSince1970 * 1000
        for (meta, kinds) in Self.canned(now: now) {
            metas[meta.id] = meta
            var t = meta.createdAt
            logs[meta.id] = kinds.enumerated().map { i, kind in
                t += 2_500
                return CodeEvent(seq: i, at: min(t, now - 1_000), kind: kind)
            }
        }
    }

    func list() -> [CodeMeta] { metas.values.sorted { $0.updatedAt > $1.updatedAt } }

    func get(_ id: String) -> (meta: CodeMeta, events: [CodeEvent])? {
        guard let meta = metas[id] else { return nil }
        return (meta, logs[id] ?? [])
    }

    func subscribe(_ id: String, from: Int, key: UUID, continuation: AsyncThrowingStream<CodeEvent, Error>.Continuation) {
        for e in logs[id] ?? [] where (e.seq ?? 0) >= from { continuation.yield(e) }
        listeners[id, default: [:]][key] = continuation
        // The running session finishes its last step a while after it is first opened.
        if id == Self.runningId, !finishing, metas[id]?.running == true {
            finishing = true
            work[id] = Task { await self.finishRunning() }
        }
    }

    func unsubscribe(_ id: String, key: UUID) {
        listeners[id]?[key] = nil
    }

    func create(cwd: String?, text: String?) -> CodeMeta {
        let now = Date().timeIntervalSince1970 * 1000
        let folder = cwd?.trimmingCharacters(in: .whitespaces).isEmpty == false ? cwd! : Self.home
        let meta = CodeMeta(id: UUID().uuidString.lowercased(), title: "New session", cwd: folder, startCwd: folder, model: "qwen4:35b-a3b-64k",
                            think: .named("medium"), mode: "auto", createdAt: now, updatedAt: now, status: "idle", todos: [])
        metas[meta.id] = meta
        logs[meta.id] = []
        if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return send(meta.id, text: text) ?? meta }
        return meta
    }

    func send(_ id: String, text: String) -> CodeMeta? {
        guard var meta = metas[id] else { return nil }
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if meta.title == "New session" { meta.title = String(clean.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(60)) }
        metas[id] = meta
        queues[id, default: []].append(clean)
        if !meta.running {
            emit(id, .status(running: true))
            work[id] = Task { await self.drain(id) }
        }
        return metas[id]
    }

    func stop(_ id: String) {
        queues[id] = []
        guard metas[id]?.running == true else { return }
        work[id]?.cancel()
        work[id] = nil
        emit(id, .error("Stopped."))
        emit(id, .status(running: false))
    }

    func rename(_ id: String, title: String) -> CodeMeta? {
        guard var meta = metas[id] else { return nil }
        meta.title = title
        metas[id] = meta
        return meta
    }

    func delete(_ id: String) {
        work[id]?.cancel()
        work[id] = nil
        for continuation in (listeners[id] ?? [:]).values { continuation.finish() }
        listeners[id] = nil
        metas[id] = nil
        logs[id] = nil
        queues[id] = nil
    }

    // MARK: Scripts

    private func finishRunning() async {
        let id = Self.runningId
        try? await Task.sleep(for: .seconds(14))
        guard !Task.isCancelled else { return }
        emit(id, .toolResult(id: "a7", name: "bash", ok: true, output: """
            > ledger-sync@1.4.0 test
            > vitest run

             Test Files  9 passed (9)
                  Tests  64 passed (64)
               Duration  3.81s
            """, meta: ["exitCode": .number(0), "seconds": .number(4.1), "cwd": .string(Self.project)]))
        let summary = #"""
            All 64 tests pass now.

            **What was wrong:** `parseCsv` split rows on `\n`, so every row from a Windows file kept a `\r` at its end and the last column came out as `"Coffee\r"`.

            **The fix:** `src/importer.ts` now splits on `/\r?\n/`, which handles both kinds of line endings. I left `report.ts` alone; it splits columns, not rows.
            """#
        await write(id, summary, ms: 5200)
        guard !Task.isCancelled else { return }
        emit(id, .todo(Self.todos(done: 3)))
        await drain(id)
    }

    /// Answers queued messages one by one, then goes idle.
    private func drain(_ id: String) async {
        while !Task.isCancelled, var queue = queues[id], !queue.isEmpty {
            let text = queue.removeFirst()
            queues[id] = queue
            emit(id, .user(text: text))
            try? await Task.sleep(for: .milliseconds(900))
            await write(id, "This is the demo, so nothing ran on a PC. Connected to Redstone, the agent would start on this in `\(metas[id]?.cwd ?? Self.home)` and you'd watch each step here.", ms: 2100)
        }
        guard !Task.isCancelled else { return }
        emit(id, .status(running: false))
        work[id] = nil
    }

    /// Streams a reply in uneven pieces, then saves it.
    private func write(_ id: String, _ text: String, ms: Double) async {
        let words = text.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        var i = 0
        while i < words.count {
            try? await Task.sleep(for: .milliseconds(Int.random(in: 60...160)))
            if Task.isCancelled { return }
            let n = Int.random(in: 2...7)
            emit(id, .delta(thinking: false, text: words[i..<min(words.count, i + n)].joined(separator: " ") + " "))
            i += n
        }
        emit(id, .assistant(text: text, thinking: nil, ms: ms, tokens: 120, tps: 131))
    }

    private func emit(_ id: String, _ kind: CodeEvent.Kind) {
        var event = CodeEvent(seq: nil, kind: kind)
        if event.isSaved {
            event.seq = logs[id]?.count ?? 0
            logs[id, default: []].append(event)
            if var meta = metas[id] {
                meta.updatedAt = event.at
                if case .status(let running) = kind { meta.status = running ? "running" : "idle" }
                if case .todo(let items) = kind { meta.todos = items }
                metas[id] = meta
            }
        }
        for c in (listeners[id] ?? [:]).values { c.yield(event) }
    }

    // MARK: Canned sessions

    private static func todos(done: Int) -> [CodeTodo] {
        ["Reproduce the failing test", "Fix how rows are split", "Run the whole suite"].enumerated().map { i, s in
            CodeTodo(content: s, status: i < done ? "completed" : i == done ? "in_progress" : "pending")
        }
    }

    private static func todoArgs(_ list: [CodeTodo]) -> [String: JSONValue] {
        ["todos": .array(list.map { .object(["content": .string($0.content), "status": .string($0.status)]) })]
    }

    private static func canned(now: Double) -> [(CodeMeta, [CodeEvent.Kind])] {
        let importer = Self.project + #"\src\importer.ts"#
        let shell: [String: JSONValue] = ["cwd": .string(Self.project)]
        let running: [CodeEvent.Kind] = [
            .user(text: "The CSV importer tests fail on Windows. Find out why and fix it."),
            .status(running: true),
            .assistant(text: "I'll run the importer tests to see the failure, then look at how it reads rows.",
                       thinking: "A test that only fails on Windows is usually line endings or path separators. Run it and read the assertion before guessing.",
                       ms: 3800, tokens: 64, tps: 128),
            .tool(id: "a1", name: "todo_write", args: todoArgs(todos(done: 0))),
            .todo(todos(done: 0)),
            .toolResult(id: "a1", name: "todo_write", ok: true, output: "To-do list updated (3 open).", meta: nil),
            .tool(id: "a2", name: "bash", args: ["command": .string("npm test -- importer")]),
            .toolResult(id: "a2", name: "bash", ok: false, output: #"""
                > ledger-sync@1.4.0 test
                > vitest run importer

                 FAIL  src/importer.test.ts > parseCsv > reads a file saved on Windows
                AssertionError: expected [ 'Coffee\r' ] to deeply equal [ 'Coffee' ]
                 > src/importer.test.ts:31:27

                 Test Files  1 failed (1)
                      Tests  1 failed | 11 passed (12)
                """#, meta: shell.merging(["exitCode": .number(1), "seconds": .number(2.4)]) { a, _ in a }),
            .tool(id: "a3", name: "grep", args: ["pattern": .string(#"split\("#), "path": .string("src")]),
            .toolResult(id: "a3", name: "grep", ok: true, output: #"""
                src\importer.ts:16:  const rows = text.split("\n");
                src\report.ts:41:  return line.split(",");
                """#, meta: nil),
            .tool(id: "a4", name: "read", args: ["path": .string(#"src\importer.ts"#)]),
            .toolResult(id: "a4", name: "read", ok: true, output: #"""
                1	import { readFile } from "node:fs/promises";
                2	
                3	export interface Row {
                4	  date: string;
                5	  payee: string;
                6	  amount: number;
                7	  category: string;
                8	}
                9	
                10	/** Reads a bank export: date, payee, amount, category. */
                11	export async function parseCsv(path: string): Promise<Row[]> {
                12	  const text = await readFile(path, "utf8");
                13	  const rows = text.split("\n");
                14	  return rows.slice(1).filter(Boolean).map((line) => {
                15	    const [date, payee, amount, category] = line.split(",");
                16	    return { date, payee, amount: Number(amount), category };
                17	  });
                18	}
                """#, meta: ["path": .string(importer), "lines": .number(18)]),
            .assistant(text: #"Found it. `parseCsv` splits the file on `\n` only, so a file saved on Windows keeps a `\r` at the end of every row and the last column never matches."#,
                       thinking: nil, ms: 2900, tokens: 41, tps: 133),
            .tool(id: "a5", name: "edit", args: ["path": .string(#"src\importer.ts"#)]),
            .toolResult(id: "a5", name: "edit", ok: true, output: "Edited \(importer) (1 replacement).", meta: [
                "path": .string(importer), "line": .number(12), "count": .number(1),
                "old": .string(#"""
                      const text = await readFile(path, "utf8");
                      const rows = text.split("\n");
                    """#),
                "new": .string(#"""
                      const text = await readFile(path, "utf8");
                      // Files saved on Windows end each row with \r\n.
                      const rows = text.split(/\r?\n/);
                    """#),
            ]),
            .tool(id: "a6", name: "todo_write", args: todoArgs(todos(done: 2))),
            .todo(todos(done: 2)),
            .toolResult(id: "a6", name: "todo_write", ok: true, output: "To-do list updated (1 open).", meta: nil),
            .tool(id: "a7", name: "bash", args: ["command": .string("npm test")]),
        ]

        let scripts = Self.home + #"\Scripts"#
        let backupScript = #"""
            $source = "$env:USERPROFILE\Documents"
            $target = "\\nas\backup\documents\$(Get-Date -Format yyyy-MM-dd)"
            robocopy $source $target /MIR /R:2 /W:5 /NP | Out-Null
            Get-ChildItem "\\nas\backup\documents" -Directory |
              Sort-Object Name -Descending | Select-Object -Skip 7 |
              Remove-Item -Recurse -Force
            """#
        let backup: [CodeEvent.Kind] = [
            .user(text: "Write a PowerShell script that copies Documents to the NAS every night and keeps a week of copies."),
            .status(running: true),
            .tool(id: "b1", name: "write", args: ["path": .string("backup-documents.ps1")]),
            .toolResult(id: "b1", name: "write", ok: true, output: "Created \(scripts)\\backup-documents.ps1.",
                        meta: ["path": .string(scripts + #"\backup-documents.ps1"#), "created": .bool(true), "before": .string(""), "after": .string(backupScript)]),
            .tool(id: "b2", name: "powershell", args: ["command": .string(#"Register-ScheduledTask -TaskName "Nightly documents backup" -Trigger (New-ScheduledTaskTrigger -Daily -At 2am) -Action (New-ScheduledTaskAction -Execute powershell.exe -Argument "-File $PWD\backup-documents.ps1")"#)]),
            .toolResult(id: "b2", name: "powershell", ok: true, output: "TaskPath  TaskName                  State\n--------  --------                  -----\n\\         Nightly documents backup  Ready",
                        meta: ["exitCode": .number(0), "seconds": .number(1.2), "cwd": .string(scripts)]),
            .assistant(text: "Done. `backup-documents.ps1` mirrors Documents into a dated folder on the NAS and deletes all but the newest seven. It runs every night at 2 AM as a scheduled task called **Nightly documents backup**.",
                       thinking: nil, ms: 6100, tokens: 52, tps: 129),
            .status(running: false),
        ]

        let shop = #"D:\Projects\shop-site"#
        let deps: [CodeEvent.Kind] = [
            .user(text: "Which dependencies in the shop site are out of date?"),
            .status(running: true),
            .tool(id: "c1", name: "bash", args: ["command": .string("npm outdated")]),
            .toolResult(id: "c1", name: "bash", ok: true, output: "Package   Current  Wanted  Latest\nastro      5.2.1   5.4.0   5.4.0\nsharp     0.33.4  0.33.5  0.34.1",
                        meta: ["exitCode": .number(0), "seconds": .number(3.0), "cwd": .string(shop)]),
            .assistant(text: "Two are behind: **astro** (5.2.1, latest 5.4.0) and **sharp** (0.33.4, latest 0.34.1). Both are minor updates. Want me to update them and run the build?",
                       thinking: nil, ms: 4400, tokens: 48, tps: 130),
            .status(running: false),
        ]

        func meta(_ id: String, _ title: String, _ cwd: String, ago: Double, running: Bool, todos: [CodeTodo]) -> CodeMeta {
            CodeMeta(id: id, title: title, cwd: cwd, startCwd: cwd, model: "qwen4:35b-a3b-64k", think: .named("medium"), mode: "auto",
                     createdAt: now - ago - 60_000, updatedAt: now - ago, status: running ? "running" : "idle", todos: todos, promptTokens: 18_406)
        }
        return [
            (meta(runningId, "Fix CSV import on Windows line endings", Self.project, ago: 20_000, running: true, todos: todos(done: 2)), running),
            (meta("8a3d61f2-0b7e-4f15-8c2d-demo00000002", "Nightly backup script for the NAS", scripts, ago: 2 * 3_600_000, running: false, todos: []), backup),
            (meta("c47e9b05-3a6f-4d28-b1e9-demo00000003", "Out-of-date packages in the shop site", shop, ago: 26 * 3_600_000, running: false, todos: []), deps),
        ]
    }
}
