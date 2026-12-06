import Foundation

/// One event of a server-side turn (see TurnEvent in src/lib/types.ts). Unknown kinds decode to `.other`.
enum TurnEvent: Decodable, Sendable {
    case turn(turnId: String, conversation: ConversationMeta, userMessage: Message?, assistant: Message)
    case status(String)
    case thinking(String)
    case content(String)
    case toolStart(id: String, name: String, label: String, code: String?)
    case toolEnd(id: String, ok: Bool, error: String?, sources: [Source]?, offset: Int?, images: [SearchImageResult]?, run: PythonRun?, memory: MemoryChange? = nil)
    case imageJob(id: String, spec: ImageJobSpec)
    case done(TurnStats)
    case debug(DebugInfo)
    case error(String)
    case imageStatus(id: String, phase: String)
    case imageProgress(id: String, step: Int, total: Int)
    case imageDone(id: String, url: String, width: Int, height: Int, seed: Double, seconds: Int)
    case imageError(id: String, message: String)
    case stopped
    case turnEnd(Message)
    case other

    private enum K: String, CodingKey {
        case t, d, text, turnId, conversation, userMessage, assistant, id, name, label, ok, error, sources, offset, images, spec, code, run, memory
        case stats, data, message, phase, step, total, url, width, height, seed, seconds
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        switch try c.decode(String.self, forKey: .t) {
        case "turn":
            self = .turn(
                turnId: try c.decode(String.self, forKey: .turnId),
                conversation: try c.decode(ConversationMeta.self, forKey: .conversation),
                userMessage: try c.decodeIfPresent(Message.self, forKey: .userMessage),
                assistant: try c.decode(Message.self, forKey: .assistant))
        case "status": self = .status(try c.decode(String.self, forKey: .text))
        case "thinking": self = .thinking(try c.decode(String.self, forKey: .d))
        case "content": self = .content(try c.decode(String.self, forKey: .d))
        case "tool_start":
            self = .toolStart(
                id: try c.decode(String.self, forKey: .id),
                name: try c.decode(String.self, forKey: .name),
                label: try c.decode(String.self, forKey: .label),
                code: try c.decodeIfPresent(String.self, forKey: .code))
        case "tool_end":
            self = .toolEnd(
                id: try c.decode(String.self, forKey: .id),
                ok: try c.decode(Bool.self, forKey: .ok),
                error: try c.decodeIfPresent(String.self, forKey: .error),
                sources: try c.decodeIfPresent([Source].self, forKey: .sources),
                offset: try c.decodeIfPresent(Int.self, forKey: .offset),
                images: try c.decodeIfPresent([SearchImageResult].self, forKey: .images),
                run: try? c.decodeIfPresent(PythonRun.self, forKey: .run),
                memory: try? c.decodeIfPresent(MemoryChange.self, forKey: .memory))
        case "image_job": self = .imageJob(id: try c.decode(String.self, forKey: .id), spec: try c.decode(ImageJobSpec.self, forKey: .spec))
        case "done": self = .done(try c.decode(TurnStats.self, forKey: .stats))
        case "debug": self = (try? c.decode(DebugInfo.self, forKey: .data)).map { .debug($0) } ?? .other
        case "error": self = .error(try c.decode(String.self, forKey: .message))
        case "image_status": self = .imageStatus(id: try c.decode(String.self, forKey: .id), phase: try c.decode(String.self, forKey: .phase))
        case "image_progress":
            self = .imageProgress(id: try c.decode(String.self, forKey: .id), step: try c.decode(Int.self, forKey: .step), total: try c.decode(Int.self, forKey: .total))
        case "image_done":
            self = .imageDone(
                id: try c.decode(String.self, forKey: .id),
                url: try c.decode(String.self, forKey: .url),
                width: try c.decode(Int.self, forKey: .width),
                height: try c.decode(Int.self, forKey: .height),
                seed: try c.decode(Double.self, forKey: .seed),
                seconds: try c.decode(Int.self, forKey: .seconds))
        case "image_error": self = .imageError(id: try c.decode(String.self, forKey: .id), message: try c.decode(String.self, forKey: .message))
        case "stopped": self = .stopped
        case "turn_end": self = .turnEnd(try c.decode(Message.self, forKey: .message))
        default: self = .other
        }
    }
}

/// Applies an event to the assistant message it builds. Mirrors src/lib/reduce.ts.
enum TurnReducer {
    static func apply(_ e: TurnEvent, to m: inout Message, now: Double = Date().timeIntervalSince1970 * 1000) {
        switch e {
        case .thinking(let d):
            m.thinking = (m.thinking ?? "") + d
            if m.thinkingStartedAt == nil { m.thinkingStartedAt = now }
        case .content(let d):
            if m.thinking != nil, m.thinkingMs == nil, let start = m.thinkingStartedAt { m.thinkingMs = now - start }
            m.content += d
        case let .toolStart(id, name, label, code):
            m.tools = (m.tools ?? []) + [ToolEvent(id: id, name: name, label: label, status: "running", code: code)]
        case let .toolEnd(id, ok, error, sources, offset, images, run, memory):
            var tools = m.tools ?? []
            if let i = tools.firstIndex(where: { $0.id == id }) {
                tools[i].status = ok ? "done" : "error"
                tools[i].error = error
                tools[i].sources = sources
                tools[i].offset = offset
                tools[i].images = images
                if let run { tools[i].run = run }
                if let memory { tools[i].memory = memory }
            } else {
                tools.append(ToolEvent(id: id, name: "tool", label: "", status: ok ? "done" : "error", error: error, sources: sources, offset: offset, images: images, run: run, memory: memory))
            }
            m.tools = tools
        case let .imageJob(id, spec):
            m.images = (m.images ?? []) + [GeneratedImage(id: id, spec: spec, status: "queued")]
        case let .imageStatus(id, phase):
            patchImage(&m, id) { $0.status = "running"; $0.progress = ImageProgress(step: 0, total: 0, phase: phase) }
        case let .imageProgress(id, step, total):
            patchImage(&m, id) { $0.status = "running"; $0.progress = ImageProgress(step: step, total: total, phase: "Rendering") }
        case let .imageDone(id, url, width, height, seed, seconds):
            patchImage(&m, id) {
                $0.status = "done"; $0.url = url; $0.width = width; $0.height = height
                $0.seed = seed; $0.seconds = seconds; $0.progress = nil; $0.error = nil
            }
        case let .imageError(id, message):
            patchImage(&m, id) { $0.status = "error"; $0.error = message; $0.progress = nil }
        case .status(let text):
            m.status = text
        case .done(let stats):
            m.status = nil
            m.stats = stats
            if m.thinkingMs == nil, m.thinking != nil, let start = m.thinkingStartedAt { m.thinkingMs = now - start }
        case .error(let message):
            m.error = message
        case .stopped:
            m.stopped = true
            m.tools = m.tools?.map { t in
                var t = t
                if t.status == "running" { t.status = "error"; t.error = "Stopped" }
                return t
            }
            m.images = m.images?.map { i in
                var i = i
                if i.status == "queued" || i.status == "running" { i.status = "error"; i.error = "Stopped"; i.progress = nil }
                return i
            }
        case .turnEnd(let final):
            m = final
        case .turn, .debug, .other:
            break
        }
    }

    private static func patchImage(_ m: inout Message, _ id: String, _ change: (inout GeneratedImage) -> Void) {
        guard var images = m.images, let i = images.firstIndex(where: { $0.id == id }) else { return }
        change(&images[i])
        m.images = images
    }
}
