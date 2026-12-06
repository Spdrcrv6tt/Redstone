import Foundation
import UIKit

/// Canned data for UI tests, screenshots and previews (launch with `-demo`). Nothing leaves the device.
final class DemoAPI: RedstoneAPI, @unchecked Sendable {
    let baseURL = URL(string: "https://demo.redstone.local")!
    private var store: [String: (ConversationMeta, [Message])] = [:]
    private let lock = NSLock()

    init() {
        let now = Date().timeIntervalSince1970 * 1000
        let code = """
        Here's a small, typed debounce with `cancel()` and `flush()`:

        ```ts src/lib/debounce.ts
        export function debounce<T extends (...args: any[]) => void>(fn: T, waitMs = 300) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          let pending: Parameters<T> | undefined;
          const run = () => {
            timer = undefined;
            if (pending) fn(...pending);
            pending = undefined;
          };
          const debounced = (...args: Parameters<T>) => {
            pending = args;
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(run, waitMs);
          };
          debounced.cancel = () => { if (timer) clearTimeout(timer); timer = undefined; pending = undefined; };
          debounced.flush = () => { if (timer) { clearTimeout(timer); run(); } };
          return debounced;
        }
        ```

        `flush()` runs the pending call right away, which is handy before a page unloads.
        """
        let sources = [
            Source(title: "Ollama v0.40.21 release notes", url: "https://github.com/ollama/ollama/releases", snippet: "Adds Qwen4-35B-A3B."),
            Source(title: "Qwen4-35B-A3B model card", url: "https://huggingface.co/Qwen", snippet: "Mixture of experts, 3B active."),
        ]
        let tuesday = """
        from fractions import Fraction
        from itertools import product

        kids = list(product("BG", range(7)))  # sex and weekday, Tuesday = 2
        pairs = [(a, b) for a in kids for b in kids]
        with_tuesday_boy = [p for p in pairs if ("B", 2) in p]
        both_boys = [p for p in with_tuesday_boy if p[0][0] == p[1][0] == "B"]
        print(len(both_boys), len(with_tuesday_boy), Fraction(len(both_boys), len(with_tuesday_boy)))
        """
        let chats: [(String, String, [Message])] = [
            ("c1", "Typed debounce with flush", [
                Message(id: "m1", role: "user", content: "Write a typed debounce in TypeScript with cancel and flush.", createdAt: now - 60_000),
                Message(id: "m2", role: "assistant", content: code, createdAt: now - 55_000, model: "qwen4:35b-a3b-64k",
                        thinking: "They want cancel and flush. Keep the pending args so flush can run them.", thinkingMs: 4200,
                        stats: TurnStats(promptTokens: 1066, outputTokens: 412, tokensPerSecond: 138, firstTokenMs: 700, contextLength: 65536)),
            ]),
            ("c2", "What's new in Ollama", [
                Message(id: "m3", role: "user", content: "What's the newest Ollama release?", createdAt: now - 3_600_000),
                Message(id: "m4", role: "assistant", content: "**Ollama 0.40.21** came out today [1]. Its headline is support for **Qwen4-35B-A3B** [2], a mixture-of-experts model with about 3B active parameters.", createdAt: now - 3_590_000, model: "qwen4:35b-a3b-64k",
                        tools: [ToolEvent(id: "t1", name: "web_search", label: "newest Ollama release", status: "done", sources: sources, offset: 0)],
                        stats: TurnStats(promptTokens: 9169, tokensPerSecond: 120, firstTokenMs: 600, contextLength: 65536)),
            ]),
            ("c4", "Two children, one a Tuesday boy", [
                Message(id: "m7", role: "user", content: "I have two children. At least one is a boy born on a Tuesday. What's the probability both are boys?", createdAt: now - 10_800_000),
                Message(id: "m8", role: "assistant", content: "**13/27**, a little under one half.\n\nOf the 196 equally likely sex-and-weekday pairs, 27 include a Tuesday boy, and 13 of those are two boys. Knowing the day makes the boy more specific, which pulls the answer from 1/3 toward 1/2.", createdAt: now - 10_790_000, model: "qwen4:35b-a3b-64k",
                        tools: [ToolEvent(id: "p1", name: "run_python", label: "from fractions import Fraction", status: "done", code: tuesday,
                                          run: PythonRun(stdout: "13 27 13/27\n", stderr: "", exitCode: 0, timedOut: false, truncated: false, ms: 140))],
                        stats: TurnStats(promptTokens: 2210, tokensPerSecond: 96, firstTokenMs: 640, contextLength: 131072)),
            ]),
            ("c5", "Quick vegetarian dinner", [
                Message(id: "m9", role: "user", content: "I'm vegetarian. What's a high-protein dinner I can make in 20 minutes?", createdAt: now - 14_400_000),
                Message(id: "m10", role: "assistant", content: "Make a chickpea and spinach curry with paneer. Fry an onion with garlic, ginger and curry paste, add a drained can of chickpeas, a can of tomatoes and cubed paneer, simmer ten minutes, then stir in two handfuls of spinach. It comes to about 35 g of protein a serving.", createdAt: now - 14_390_000, model: "qwen4:35b-a3b-64k",
                        tools: [ToolEvent(id: "r1", name: "remember", label: "John is vegetarian.", status: "done",
                                          memory: MemoryChange(action: "saved", id: 4, text: "John is vegetarian."))],
                        stats: TurnStats(promptTokens: 3120, tokensPerSecond: 124, firstTokenMs: 580, contextLength: 131072)),
            ]),
            ("c3", "Lighthouse at dusk", [
                Message(id: "m5", role: "user", content: "A red brick lighthouse on a rocky coast at dusk, 35mm photo", createdAt: now - 86_400_000),
                Message(id: "m6", role: "assistant", content: "", createdAt: now - 86_390_000, model: "Z-Image",
                        images: [GeneratedImage(id: "g1", spec: ImageJobSpec(prompt: "A red brick lighthouse on a rocky coast at dusk, 35mm photo", aspect: "landscape", quality: "photo"), status: "done", url: "/demo/lighthouse.png", width: 1728, height: 1344, seed: 42, seconds: 96)]),
            ]),
        ]
        for (i, c) in chats.enumerated() {
            let meta = ConversationMeta(id: c.0, title: c.1, model: "qwen4:35b-a3b-64k", createdAt: now - Double(i) * 3_600_000, updatedAt: now - Double(i) * 3_600_000, messageCount: c.2.count)
            store[c.0] = (meta, c.2)
        }
    }

    func models() async throws -> (models: [ModelInfo], loaded: [String]) {
        let q = ModelInfo(name: "qwen4:35b-a3b-64k", sizeBytes: 36_000_000_000, parameterSize: "35B", quantization: "Q4_K_M", family: "qwen4", capabilities: ["completion", "tools", "vision", "thinking"], contextLength: 65536,
                          thinkLevels: [.flag(false), .named("low"), .named("medium"), .named("high"), .named("xhigh"), .named("max")], thinkDefault: .named("high"))
        let g = ModelInfo(name: "gemma4:26b", sizeBytes: 17_000_000_000, parameterSize: "26B", quantization: "Q4_K_M", family: "gemma4", capabilities: ["completion", "tools", "vision", "thinking"], contextLength: 8192,
                          thinkLevels: [.flag(false), .flag(true)], thinkDefault: .flag(true))
        return ([q, g], ["qwen4:35b-a3b-64k"])
    }

    func conversations() async throws -> [ConversationMeta] {
        lock.withLock { store.values.map(\.0).sorted { $0.updatedAt > $1.updatedAt } }
    }

    func conversation(_ id: String) async throws -> (meta: ConversationMeta, messages: [Message], activeTurn: String?) {
        guard let c = lock.withLock({ store[id] }) else { throw APIError(message: "Conversation not found.", status: 404) }
        return (c.0, c.1, nil)
    }

    func patchConversation(_ id: String, title: String?, model: String?, pinned: Bool?) async throws {}
    func deleteConversation(_ id: String) async throws { lock.withLock { _ = store.removeValue(forKey: id) } }
    func settings() async throws -> SharedSettings { SharedSettings(displayName: "John", defaultModel: "qwen4:35b-a3b-64k", searchMode: "auto", imageTool: true) }
    func saveSettings(_ s: SharedSettings) async throws {}

    private var memoryList: [MemoryEntry] = [
        MemoryEntry(id: 1, text: "John prefers short answers unless he asks for detail.", createdAt: 1_796_400_000_000, updatedAt: 1_796_400_000_000, source: "model"),
        MemoryEntry(id: 2, text: "John writes TypeScript for the web and Swift for iOS.", createdAt: 1_796_450_000_000, updatedAt: 1_796_450_000_000, source: "model"),
        MemoryEntry(id: 3, text: "John prefers metric units.", createdAt: 1_796_500_000_000, updatedAt: 1_796_500_000_000, source: "user"),
    ]
    func memories() async throws -> [MemoryEntry] { lock.withLock { memoryList } }
    func addMemory(_ text: String) async throws -> [MemoryEntry] {
        lock.withLock {
            let now = Date().timeIntervalSince1970 * 1000
            memoryList.append(MemoryEntry(id: (memoryList.map(\.id).max() ?? 0) + 1, text: text, createdAt: now, updatedAt: now, source: "user"))
            return memoryList
        }
    }
    func editMemory(_ id: Int, text: String) async throws -> [MemoryEntry] {
        lock.withLock {
            if let i = memoryList.firstIndex(where: { $0.id == id }) { memoryList[i].text = text }
            return memoryList
        }
    }
    func deleteMemory(_ id: Int) async throws -> [MemoryEntry] { lock.withLock { memoryList.removeAll { $0.id == id }; return memoryList } }
    func clearMemories() async throws -> [MemoryEntry] { lock.withLock { memoryList = []; return memoryList } }

    func upload(name: String, mimeType: String, kind: String, path: String?, data: String) async throws -> Attachment {
        Attachment(id: UUID().uuidString, name: name, mimeType: mimeType, size: data.count, kind: kind, path: path)
    }

    func startTurn(conversationId: String, body: TurnBody) -> AsyncThrowingStream<TurnEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let now = Date().timeIntervalSince1970 * 1000
                let user = Message(id: UUID().uuidString, role: "user", content: body.content ?? body.prompt ?? "", createdAt: now)
                let assistant = Message(id: UUID().uuidString, role: "assistant", content: "", createdAt: now, model: body.settings.model)
                let meta = ConversationMeta(id: conversationId, title: String((body.content ?? "New chat").prefix(60)), model: body.settings.model, createdAt: now, updatedAt: now, messageCount: 2)
                self.lock.withLock {
                    var c = self.store[conversationId] ?? (meta, [])
                    c.1.append(user)
                    self.store[conversationId] = c
                }
                continuation.yield(.turn(turnId: "demo-turn", conversation: meta, userMessage: user, assistant: assistant))
                var final = assistant
                let reply = """
                Sure. The quickest honest answer is to measure the work itself, a few times, and look at the spread rather than a single number. One run tells you very little, because the first call pays for caches, page faults and anything lazy.

                Here's the short version:

                1. **Measure first.** Profile before changing anything, so you know where the time actually goes.
                2. **Fix the hot path.** One change at a time, and measure again after each one.

                ```swift
                let start = ContinuousClock.now
                work()
                print(ContinuousClock.now - start)
                ```

                For anything that runs in a loop, take the median of a few dozen runs. If the numbers swing a lot, something else on the machine is competing for it, and that is worth knowing too.
                """
                // A moment of thinking first, its status line changing with each step, as the server sends it.
                let steps: [(String, String)] = [
                    ("Thinking about how to time a function", "The user wants to time a function. "),
                    ("Comparing ContinuousClock and Date", "Let me compare ContinuousClock and Date: the clock is monotonic, Date can jump. "),
                    ("Drafting the reply", "Now I'll draft the reply: measure, repeat, look at the spread."),
                ]
                for (status, thought) in steps {
                    for ev in [TurnEvent.status(status), .thinking(thought)] {
                        TurnReducer.apply(ev, to: &final)
                        continuation.yield(ev)
                    }
                    try? await Task.sleep(for: .milliseconds(1000))
                }
                // Like a real connection: text arrives in uneven bursts of a few words, not one at a time.
                let words = reply.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
                var i = 0
                while i < words.count {
                    try? await Task.sleep(for: .milliseconds(Int.random(in: 70...190)))
                    let n = Int.random(in: 2...9)
                    let chunk = words[i..<min(words.count, i + n)].joined(separator: " ") + " "
                    i += n
                    let ev = TurnEvent.content(chunk)
                    TurnReducer.apply(ev, to: &final)
                    continuation.yield(ev)
                }
                let stats = TurnStats(promptTokens: 812, outputTokens: 64, tokensPerSecond: 141, firstTokenMs: 420, contextLength: 65536)
                TurnReducer.apply(.done(stats), to: &final)
                self.lock.withLock { self.store[conversationId]?.1.append(final) }
                continuation.yield(.done(stats))
                continuation.yield(.turnEnd(final))
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func attachTurn(_ id: String, from: Int) -> AsyncThrowingStream<TurnEvent, Error> {
        AsyncThrowingStream { $0.finish() }
    }

    func stopTurn(_ id: String) async throws {}

    func socketRequest(_ path: String) -> URLRequest? { nil }

    func data(for path: String) async throws -> Data {
        // A painted stand-in for generated images and photos.
        let size = CGSize(width: 864, height: 672)
        let image = UIGraphicsImageRenderer(size: size).image { ctx in
            UIColor(red: 0.16, green: 0.19, blue: 0.27, alpha: 1).setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            UIColor(red: 0.85, green: 0.45, blue: 0.30, alpha: 1).setFill()
            ctx.fill(CGRect(x: 0, y: size.height * 0.62, width: size.width, height: size.height * 0.38))
            UIColor(red: 0.72, green: 0.16, blue: 0.13, alpha: 1).setFill()
            ctx.fill(CGRect(x: size.width * 0.46, y: size.height * 0.2, width: size.width * 0.08, height: size.height * 0.44))
        }
        return image.pngData() ?? Data()
    }
}
