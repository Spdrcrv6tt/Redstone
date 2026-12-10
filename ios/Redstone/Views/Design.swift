import SwiftUI

/// Redstone's look on iOS 26: a plain canvas (white or true black), Liquid Glass only on the controls that
/// float over it, and one warm accent for the actions that matter (send, Live, links).
///
/// Glass rules used across the app:
/// - Buttons use the system `.glass` and `.glassProminent` styles, so they lift, flex and light up under the
///   finger like the system's own controls. Custom glass shapes (the composer field) use `.interactive()`.
/// - Glass sits on content, never on other glass. Things that change shape together share one
///   `GlassEffectContainer` and `glassEffectID`s, so they morph instead of cutting.
enum Look {
    /// A soft gray page rather than pure black or white (dark matches the Claude app's #191919).
    static let canvas = Color(light: 0xF7F7F5, dark: 0x191919)
    /// The round controls inside the composer (+, the model, the mic).
    static let control = Color(light: 0xE9E9E5, dark: 0x2D2D2D)
    /// The voice button at rest and its glyph: the page's strongest contrast. Fixed colors, since the hierarchical
    /// .primary turns vibrant (a washed-out gray) inside glass.
    static let voice = Color(light: 0x1F1E1D, dark: 0xEFEFEF)
    static let onVoice = Color(light: 0xF7F7F5, dark: 0x1E1E1E)
    /// The picked tab's pill.
    static let tabPill = Color(light: 0xE2E2DD, dark: 0x3B3B3B)
    /// The greeting on a new chat: quieter than the reply text.
    static let greeting = Color(light: 0x3B3A36, dark: 0xC2C2C2)
    /// Secondary words in a control (the reasoning level beside the model's name).
    static let muted = Color(light: 0x8C8B86, dark: 0x959595)
    static let bubble = Color(light: 0xEAEAE6, dark: 0x2C2D2A)
    static let card = Color(light: 0xEFEFEC, dark: 0x1E1E1D)
    static let hairline = Color(light: 0xDEDED9, dark: 0x2E2E2C)
    /// Reply text: a warm near-black or near-white, easier on the eye than pure.
    static let prose = Color(light: 0x1F1E1D, dark: 0xEDECE8)
    /// Source chips in replies.
    static let chip = Color(light: 0xE4E4DF, dark: 0x0D0D0D)
    static let chipText = Color(light: 0x5E5D58, dark: 0xC8C9C6)
    static let ember = Color(red: 0.94, green: 0.17, blue: 0.18)

    /// The greeting and glow gradient, in the Redstone mark's reds warmed toward amber.
    static let flame = LinearGradient(
        colors: [Color(red: 1.0, green: 0.48, blue: 0.27), Color(red: 0.94, green: 0.17, blue: 0.18), Color(red: 0.70, green: 0.10, blue: 0.35)],
        startPoint: .leading, endPoint: .trailing)

    /// One spring for every glass morph, so the composer, Live and the chat list all move alike.
    static let morph = Animation.spring(response: 0.42, dampingFraction: 0.78)
    /// The chat list sliding in and out.
    static let slide = Animation.spring(response: 0.36, dampingFraction: 0.88)
}

/// The Redstone mark turning slowly, shown while the model works (the role Gemini's sparkle plays).
/// Redstone's working animation: three ember dots in a small orbit. Every 0.8 s they step a third of a
/// turn on a real spring (quick, with a touch of overshoot), drawing in toward the center mid-step and
/// easing back out, then rest. Snappy steps at an unhurried tempo. With Reduce Motion they hold still and
/// only fade gently.
struct ThinkingMark: View {
    var size: CGFloat = 22
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            Canvas { ctx, canvas in
                Orbit(t: t, still: reduceMotion).draw(in: &ctx, size: canvas)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// One frame of the working orbit.
private struct Orbit {
    let t: Double
    let still: Bool

    /// One step every `period` seconds; the spring settles well within it, the rest is a pause.
    private static let period = 0.8
    private static let colors = [Color(red: 1.0, green: 0.52, blue: 0.3), Color(red: 0.94, green: 0.17, blue: 0.18), Color(red: 0.72, green: 0.1, blue: 0.22)]

    /// Step response of an underdamped spring (about 8% overshoot, settled in ~0.45 s).
    private static func spring(_ x: Double) -> Double {
        let w = 13.0, z = 0.62
        let wd = w * (1 - z * z).squareRoot()
        return 1 - exp(-z * w * x) * (cos(wd * x) + (z * w / wd) * sin(wd * x))
    }

    func draw(in ctx: inout GraphicsContext, size: CGSize) {
        let c = CGPoint(x: size.width / 2, y: size.height / 2)
        let side = min(size.width, size.height)
        let dot = side * 0.26
        var radius = side * 0.27
        var angle = -Double.pi / 2
        var alpha = 1.0

        if still {
            alpha = 0.7 + 0.3 * (0.5 + 0.5 * sin(t * 2.4))
        } else {
            let step = (t / Self.period).rounded(.down)
            let x = t - step * Self.period
            angle += (step + Self.spring(x)) * 2 * .pi / 3
            // Draw in during the first part of the step, then ease back out.
            let pull = x < 0.34 ? sin(.pi * x / 0.34) : 0
            radius *= 1 - 0.3 * pull
        }

        for i in 0..<3 {
            let a = angle + Double(i) * 2 * .pi / 3
            let p = CGPoint(x: c.x + CGFloat(cos(a)) * radius, y: c.y + CGFloat(sin(a)) * radius)
            let rect = CGRect(x: p.x - dot / 2, y: p.y - dot / 2, width: dot, height: dot)
            ctx.fill(Path(ellipseIn: rect), with: .color(Self.colors[i].opacity(alpha)))
        }
    }
}

/// Text with a light sweeping across it, for "Thinking" and similar live states.
struct ShimmerText: View {
    let text: String
    @State private var phase: CGFloat = -1

    var body: some View {
        Text(text)
            .foregroundStyle(.secondary)
            .overlay {
                GeometryReader { geo in
                    LinearGradient(colors: [.clear, .primary.opacity(0.85), .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: geo.size.width * 0.6)
                        .offset(x: phase * geo.size.width * 1.6)
                }
                .mask(Text(text))
                .allowsHitTesting(false)
            }
            .onAppear {
                withAnimation(.linear(duration: 1.4).repeatForever(autoreverses: false)) { phase = 1 }
            }
    }
}

/// Press feedback for solid controls that sit inside glass (where a glass button style would put glass
/// on glass): a quick springy squeeze.
struct PressScale: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.86 : 1)
            .opacity(configuration.isPressed ? 0.85 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.6), value: configuration.isPressed)
    }
}

/// A quiet icon button for rows of actions on content (under a reply, in a code block). Not glass: glass
/// is for the controls that float over content, not for the content itself.
struct RowIconButton: View {
    let systemImage: String
    let label: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 18, weight: .regular))
                .frame(width: 42, height: 42)
                .contentShape(Rectangle())
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .accessibilityLabel(label)
    }
}

struct ErrorBanner: View {
    let text: String
    var dismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Look.ember)
            Text(text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
            Button(action: dismiss) {
                Image(systemName: "xmark").font(.footnote.weight(.semibold)).frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss")
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: .rect(cornerRadius: 22, style: .continuous))
        .padding(.horizontal, 14)
    }
}

/// The menu glyph in the round top-left button: two lines, the lower one shorter.
struct MenuGlyph: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Capsule().frame(width: 19, height: 2)
            Capsule().frame(width: 12, height: 2)
        }
        // A fixed color: a hierarchical style turns vibrant (dim gray) on the glass button.
        .foregroundStyle(Look.prose)
        .frame(width: 22, height: 22)
        .accessibilityHidden(true)
    }
}

/// The greeting on a new chat or Code session: "Good morning", "Good afternoon" or "Good evening", with the first name.
enum Greeting {
    static func text(hour: Int, firstName: String?) -> String {
        let part = hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"
        guard let name = firstName?.trimmingCharacters(in: .whitespaces), !name.isEmpty else { return part }
        return "\(part), \(name)"
    }

    static func now(firstName: String?) -> String {
        text(hour: Calendar.current.component(.hour, from: .now), firstName: firstName)
    }
}

/// Whether the keyboard is up, for things that only show while it's down (the tabs on a new chat).
@Observable @MainActor
final class KeyboardState {
    static let shared = KeyboardState()
    private(set) var visible = false

    private init() {
        let center = NotificationCenter.default
        center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { KeyboardState.shared.visible = true }
        }
        center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { KeyboardState.shared.visible = false }
        }
    }
}

/// Chat and Code as tabs under the composer on a new chat or session, the picked one in a soft pill. Hidden while
/// typing. On iPad the sidebar switches between them instead.
struct SectionTabs: View {
    @Binding var section: AppSection

    var body: some View {
        if !KeyboardState.shared.visible {
            HStack(spacing: 0) {
                tab(.chats, "Chat", "bubble.left.and.bubble.right.fill", id: "tab.chat")
                tab(.code, "Code", "chevron.left.forwardslash.chevron.right", id: "tab.code")
            }
            .frame(maxWidth: 420)
            .padding(.horizontal, 24)
            .transition(.opacity)
        }
    }

    private func tab(_ value: AppSection, _ title: String, _ icon: String, id: String) -> some View {
        let picked = section == value
        return Button {
            withAnimation(.smooth(duration: 0.3)) { section = value }
        } label: {
            Image(systemName: icon)
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(picked ? AnyShapeStyle(.primary) : AnyShapeStyle(Look.muted.opacity(0.8)))
                .frame(width: 68, height: 44)
                .background { if picked { Capsule().fill(Look.tabPill) } }
                .frame(maxWidth: .infinity)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressScale())
        .accessibilityLabel(title)
        .accessibilityIdentifier(id)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }
}

struct ShareText: Identifiable {
    let text: String
    var id: Int { text.hashValue }
}

struct IdentifiedURL: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}
