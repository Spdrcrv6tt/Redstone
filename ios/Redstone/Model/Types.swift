import Foundation

// Mirrors src/lib/types.ts on the server. Keep the two in step.

/// A reasoning setting: Ollama takes `false`, `true`, or a named level such as "high".
enum ThinkLevel: Codable, Hashable, Sendable {
    case flag(Bool)
    case named(String)

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let b = try? c.decode(Bool.self) { self = .flag(b) } else { self = .named(try c.decode(String.self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .flag(let b): try c.encode(b)
        case .named(let s): try c.encode(s)
        }
    }

    var label: String {
        switch self {
        case .flag(let b): return b ? "On" : "Off"
        case .named(let s):
            switch s {
            case "low": return "Low"
            case "medium": return "Medium"
            case "high": return "High"
            case "xhigh": return "Extra high"
            case "max": return "Max"
            default: return s.capitalized
            }
        }
    }

    var storageKey: String {
        switch self {
        case .flag(let b): return b ? "true" : "false"
        case .named(let s): return s
        }
    }
}

struct ModelInfo: Codable, Hashable, Identifiable, Sendable {
    var name: String
    var sizeBytes: Int64?
    var parameterSize: String
    var quantization: String
    var family: String
    var capabilities: [String]
    var contextLength: Int
    var thinkLevels: [ThinkLevel]
    var thinkDefault: ThinkLevel?
    /// The online service an online model runs on ("Amazon Bedrock"); nil for Ollama's models.
    var provider: String? = nil

    var id: String { name }
    var canSee: Bool { capabilities.contains("vision") }
    var canUseTools: Bool { capabilities.contains("tools") }
    var canThink: Bool { capabilities.contains("thinking") }

    var details: String {
        var caps: [String] = []
        if canUseTools { caps.append("tools") }
        if canSee { caps.append("images") }
        if canThink { caps.append("reasoning") }
        var parts = [provider ?? "", parameterSize, quantization]
        if contextLength > 0 { parts.append("\(contextLength / 1024)K context") }
        if !caps.isEmpty { parts.append(caps.joined(separator: ", ")) }
        return parts.filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

struct Attachment: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var name: String
    var mimeType: String
    var size: Int
    var kind: String
    var path: String?

    var isImage: Bool { kind == "image" }
}

struct Source: Codable, Hashable, Sendable {
    var title: String
    var url: String
    var snippet: String

    var host: String { URL(string: url)?.host()?.replacingOccurrences(of: "www.", with: "") ?? url }
}

struct SearchImageResult: Codable, Hashable, Sendable {
    var title: String
    var thumbnailUrl: String
    var imageUrl: String
    var sourceUrl: String
    var width: Int?
    var height: Int?
}

struct ToolEvent: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var name: String
    var label: String
    var status: String
    var error: String?
    var sources: [Source]?
    var offset: Int?
    var images: [SearchImageResult]?
    /// run_python: the script, and what it printed once it ran.
    var code: String?
    var run: PythonRun?
    /// remember, update_memory, forget: what changed in saved memory.
    var memory: MemoryChange?

    static let memoryTools: Set<String> = ["remember", "update_memory", "forget"]
    var isMemory: Bool { Self.memoryTools.contains(name) }
}

/// A memory tool call's effect ("saved", "duplicate", "updated" or "forgot").
struct MemoryChange: Codable, Hashable, Sendable {
    var action: String
    var id: Int
    var text: String
}

/// One saved memory: a short fact about the user that every new chat is given.
struct MemoryEntry: Codable, Hashable, Identifiable, Sendable {
    var id: Int
    var text: String
    var createdAt: Double
    var updatedAt: Double
    /// "model" when the assistant saved it, "user" when it was added in Settings.
    var source: String
}

/// One run_python result from the sandbox (stdout and stderr are each cut to 8 KB).
struct PythonRun: Codable, Hashable, Sendable {
    var stdout: String
    var stderr: String
    var exitCode: Int
    var timedOut: Bool
    var truncated: Bool
    var ms: Double
    /// Files the script saved (drawings, charts, DXF and other downloads), kept by the server as attachments.
    var files: [RunFile]?

    enum CodingKeys: String, CodingKey {
        case stdout, stderr, truncated, ms, files
        case exitCode = "exit_code"
        case timedOut = "timed_out"
    }
}

/// A file a run_python script saved, served at /api/attachments/{id}. "image" (PNG, JPEG, GIF, WebP) shows under
/// the reply; "file" is a download.
struct RunFile: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var name: String
    var mimeType: String
    var size: Int
    var kind: String
    var width: Int?
    var height: Int?
    /// A PNG made from an SVG the script saved: the SVG's name.
    var previewOf: String?

    var isPicture: Bool { kind == "image" }
    var path: String { "api/attachments/\(id)" }
    var downloadPath: String { "api/attachments/\(id)?download=1" }
}

struct ImageJobSpec: Codable, Hashable, Sendable {
    var prompt: String
    var negativePrompt: String?
    var aspect: String
    var quality: String
}

struct ImageProgress: Codable, Hashable, Sendable {
    var step: Int
    var total: Int
    var phase: String
}

struct GeneratedImage: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var spec: ImageJobSpec
    var status: String
    var progress: ImageProgress?
    var url: String?
    var width: Int?
    var height: Int?
    var seed: Double?
    var seconds: Int?
    var error: String?
}

struct TurnStats: Codable, Hashable, Sendable {
    var promptTokens: Int?
    var outputTokens: Int?
    var tokensPerSecond: Double?
    var firstTokenMs: Double?
    var totalMs: Double?
    var doneReason: String?
    var contextLength: Int?
    var trimmedMessages: Int?

    var summary: String {
        var parts: [String] = []
        if let t = tokensPerSecond { parts.append(String(format: "%.0f tok/s", t)) }
        if let f = firstTokenMs { parts.append(String(format: "first token %.1f s", f / 1000)) }
        if let p = promptTokens {
            let ctx = contextLength.map { " of \($0 / 1024)K" } ?? ""
            parts.append("\(p.formatted())\(ctx) context")
        }
        return parts.joined(separator: ", ")
    }
}

struct Message: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var role: String
    var content: String
    var createdAt: Double
    var model: String?
    var thinking: String?
    var thinkingMs: Double?
    var thinkingStartedAt: Double?
    var attachments: [Attachment]?
    var tools: [ToolEvent]?
    var images: [GeneratedImage]?
    var stats: TurnStats?
    var error: String?
    var stopped: Bool?
    /// While the reply builds: what the model is doing ("Checking the date math"). Cleared when it's done.
    var status: String?

    var isUser: Bool { role == "user" }

    /// Files run_python saved in this reply, the latest of each name (a script that's fixed and run again saves
    /// over its first try).
    var runFiles: [RunFile] {
        var out: [RunFile] = []
        for tool in tools ?? [] {
            for file in tool.run?.files ?? [] {
                out.removeAll { $0.name == file.name }
                out.append(file)
            }
        }
        return out
    }

    /// Sources in citation order: each tool's results sit at the offset the server numbered them from.
    var citationSources: [Source] {
        var out: [Int: Source] = [:]
        var next = 0
        for t in tools ?? [] {
            guard let sources = t.sources, !sources.isEmpty else { continue }
            let start = t.offset ?? next
            for (i, s) in sources.enumerated() { out[start + i] = s }
            next = max(next, start + sources.count)
        }
        return (0..<next).compactMap { out[$0] }
    }
}

struct ConversationMeta: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var title: String
    var model: String
    var createdAt: Double
    var updatedAt: Double
    var messageCount: Int
    var pinned: Bool?
    var activeTurn: String?

    var updated: Date { Date(timeIntervalSince1970: updatedAt / 1000) }
}

struct DebugInfo: Codable, Hashable, Sendable {
    var model: String
    var tools: [String]
    var systemPrompt: String
    var messageCount: Int
    var trimmedMessages: Int
    var estimatedPromptTokens: Int
}

/// Preferences shared with the web app through /api/settings.
struct SharedSettings: Codable, Hashable, Sendable {
    var displayName: String?
    var defaultModel: String?
    var systemPrompt: String?
    var temperature: Double?
    var numCtx: Int?
    var think: [String: ThinkLevel]?
    var searchMode: String?
    var imageTool: Bool?
    var pythonTool: Bool?
    var memory: Bool?
    var imageQuality: String?
    var imageAspect: String?
}

/// Everything the server needs to run one reply.
struct TurnSettings: Codable, Sendable {
    var model: String
    var think: ThinkLevel?
    var searchMode: String
    var imageTool: Bool
    var pythonTool: Bool = true
    var memory: Bool = true
    var temperature: Double?
    var numCtx: Int?
    var systemPrompt: String?
    var displayName: String?
}
