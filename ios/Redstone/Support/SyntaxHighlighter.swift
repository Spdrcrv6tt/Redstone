import SwiftUI

/// A small, dependency-free highlighter: comments and strings first, then numbers and keywords outside them.
/// Good enough to read code on a phone; it is not a parser.
enum SyntaxHighlighter {
    private static let maxLength = 60_000

    private static let cLike: Set<String> = ["if", "else", "for", "while", "do", "switch", "case", "default", "break", "continue", "return", "const", "static", "struct", "enum", "class", "public", "private", "protected", "new", "try", "catch", "throw", "true", "false", "null", "void", "this", "import", "package", "extends", "implements", "interface", "final", "virtual", "override", "namespace", "using", "typedef", "sizeof", "auto", "int", "char", "float", "double", "long", "bool", "unsigned"]
    private static let keywords: [String: Set<String>] = [
        "swift": ["func", "let", "var", "if", "else", "guard", "return", "struct", "class", "enum", "protocol", "extension", "import", "for", "in", "while", "switch", "case", "default", "break", "continue", "self", "Self", "init", "deinit", "true", "false", "nil", "try", "throws", "throw", "async", "await", "private", "public", "internal", "fileprivate", "static", "final", "some", "any", "where", "do", "catch", "defer", "inout", "weak", "mutating", "override", "typealias", "associatedtype", "actor", "nonisolated", "lazy"],
        "typescript": ["const", "let", "var", "function", "return", "if", "else", "for", "while", "of", "in", "new", "class", "extends", "implements", "interface", "type", "enum", "export", "import", "from", "default", "as", "async", "await", "try", "catch", "finally", "throw", "true", "false", "null", "undefined", "this", "typeof", "instanceof", "switch", "case", "break", "continue", "void", "readonly", "public", "private", "protected", "static", "keyof", "never", "unknown", "any", "string", "number", "boolean", "yield"],
        "python": ["def", "class", "return", "if", "elif", "else", "for", "while", "in", "not", "and", "or", "is", "import", "from", "as", "with", "try", "except", "finally", "raise", "pass", "break", "continue", "lambda", "yield", "None", "True", "False", "async", "await", "global", "nonlocal", "self", "match", "case"],
        "rust": ["fn", "let", "mut", "pub", "struct", "enum", "impl", "trait", "use", "mod", "crate", "self", "Self", "super", "if", "else", "match", "for", "while", "loop", "in", "return", "break", "continue", "as", "ref", "move", "async", "await", "dyn", "where", "unsafe", "const", "static", "true", "false", "type", "Some", "None", "Ok", "Err"],
        "go": ["func", "package", "import", "var", "const", "type", "struct", "interface", "map", "chan", "go", "defer", "return", "if", "else", "for", "range", "switch", "case", "default", "break", "continue", "select", "nil", "true", "false", "make", "new", "len", "append", "error", "string", "int", "bool"],
        "shell": ["if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case", "esac", "function", "return", "export", "local", "echo", "cd", "sudo", "set", "exit", "source"],
        "powershell": ["function", "param", "if", "else", "elseif", "foreach", "for", "while", "switch", "return", "try", "catch", "finally", "throw", "begin", "process", "end", "$true", "$false", "$null"],
        "sql": ["select", "from", "where", "and", "or", "not", "insert", "into", "values", "update", "set", "delete", "create", "table", "index", "on", "join", "left", "right", "inner", "outer", "group", "by", "order", "having", "limit", "as", "distinct", "null", "primary", "key", "references", "alter", "drop", "with", "union", "case", "when", "then", "else", "end"],
    ]

    private static func family(_ lang: String) -> (words: Set<String>, line: [String], block: Bool, caseInsensitive: Bool) {
        switch lang {
        case "python", "ruby", "yaml", "toml", "r": return (keywords["python"]!, ["#"], false, false)
        case "shell": return (keywords["shell"]!, ["#"], false, false)
        case "powershell": return (keywords["powershell"]!, ["#"], false, true)
        case "sql": return (keywords["sql"]!, ["--"], true, true)
        case "lua": return (cLike, ["--"], false, false)
        case "swift": return (keywords["swift"]!, ["//"], true, false)
        case "typescript", "javascript": return (keywords["typescript"]!, ["//"], true, false)
        case "rust": return (keywords["rust"]!, ["//"], true, false)
        case "go": return (keywords["go"]!, ["//"], true, false)
        case "json": return (["true", "false", "null"], [], false, false)
        default: return (cLike, ["//", "#"], true, false)
        }
    }

    static func highlight(_ code: String, language: String) -> AttributedString {
        var out = AttributedString(code)
        guard code.count <= maxLength, !["text", "markdown", "plaintext", "diff"].contains(language) || language == "diff" else { return out }
        let ns = code as NSString
        let full = NSRange(location: 0, length: ns.length)
        var taken = [Bool](repeating: false, count: ns.length)

        func color(_ range: NSRange, _ c: Color, italic: Bool = false) {
            guard let r = Range(range, in: code),
                  let lo = AttributedString.Index(r.lowerBound, within: out),
                  let hi = AttributedString.Index(r.upperBound, within: out) else { return }
            out[lo..<hi].foregroundColor = c
            if italic { out[lo..<hi].font = .system(size: 13, design: .monospaced).italic() }
        }

        func mark(_ pattern: String, _ c: Color, italic: Bool = false, options: NSRegularExpression.Options = []) {
            guard let re = try? NSRegularExpression(pattern: pattern, options: options) else { return }
            for m in re.matches(in: code, range: full) {
                let r = m.range
                if r.length == 0 || taken[r.location] { continue }
                for i in r.location..<min(r.location + r.length, taken.count) { taken[i] = true }
                color(r, c, italic: italic)
            }
        }

        if language == "diff" {
            mark(#"(?m)^\+.*$"#, Palette.string)
            mark(#"(?m)^-.*$"#, Palette.deleted)
            mark(#"(?m)^@@.*$"#, Palette.meta)
            return out
        }

        let f = family(language)
        if f.block { mark(#"/\*[\s\S]*?\*/"#, Palette.comment, italic: true) }
        for prefix in f.line {
            mark("(?m)\(NSRegularExpression.escapedPattern(for: prefix)).*$", Palette.comment, italic: true)
        }
        mark(#"\"\"\"[\s\S]*?\"\"\"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`"#, Palette.string)
        mark(#"\b(?:0x[0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b"#, Palette.number)
        if !f.words.isEmpty {
            let words = f.words.map { NSRegularExpression.escapedPattern(for: $0) }.joined(separator: "|")
            mark("(?<![\\w$.])(?:\(words))(?![\\w])", Palette.keyword, options: f.caseInsensitive ? [.caseInsensitive] : [])
        }
        mark(#"\b[A-Z][A-Za-z0-9_]*\b"#, Palette.type)
        mark(#"\b[a-zA-Z_][A-Za-z0-9_]*(?=\s*\()"#, Palette.function)
        return out
    }

    enum Palette {
        static let keyword = Color(light: 0xB3261E, dark: 0xFF8A80)
        static let string = Color(light: 0x0A7A3C, dark: 0x8AD6A6)
        static let number = Color(light: 0x985200, dark: 0xF2B866)
        static let comment = Color(light: 0x6B7280, dark: 0x8B8F96)
        static let type = Color(light: 0x0B6585, dark: 0x6FC8E3)
        static let function = Color(light: 0x1D55A5, dark: 0x8FBCFF)
        static let meta = Color(light: 0x7B6F62, dark: 0xB3A898)
        static let deleted = Color(light: 0xB3261E, dark: 0xFF8A80)
    }
}

extension Color {
    /// A color that follows light and dark mode, from two hex values.
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in
            let v = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
        })
    }
}
