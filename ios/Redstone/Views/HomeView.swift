import SwiftUI

/// A new chat: the mark and one centered question, with the ember glow rising behind the composer.
struct HomeView: View {
    let chat: ChatStore
    @Bindable var composer: ComposerModel
    @Environment(SettingsStore.self) private var settings
    @State private var appeared = false

    private var greeting: String {
        guard let n = settings.shared.displayName?.trimmingCharacters(in: .whitespaces), !n.isEmpty,
              let first = n.split(separator: " ").first else { return "What should we focus on?" }
        return "Hi \(first), what’s on your mind?"
    }

    var body: some View {
        ZStack {
            EmberGlow(intensity: composer.text.isEmpty ? 0.75 : 1)
                .frame(maxHeight: .infinity, alignment: .bottom)
                .ignoresSafeArea()
                .animation(.smooth(duration: 0.8), value: composer.text.isEmpty)
            VStack(spacing: 18) {
                RedstoneMark().frame(width: 34, height: 34)
                Text(greeting)
                    .font(.system(size: 30, weight: .regular))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 40)
            }
            .offset(y: -50)
            .opacity(appeared ? 1 : 0)
            .scaleEffect(appeared ? 1 : 0.96)
        }
        .onAppear { withAnimation(.smooth(duration: 0.7)) { appeared = true } }
    }
}

/// A halftone field of ember-coloured dots, densest at the bottom, slowly breathing.
/// Redstone's take on the glow assistant apps put behind their composer.
struct EmberGlow: View {
    var intensity: Double = 1
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack(alignment: .bottom) {
            // A soft wash of colour under the dots, so the glow reads in light mode too.
            Ellipse()
                .fill(LinearGradient(colors: [Color(red: 1, green: 0.55, blue: 0.3), Look.ember, Color(red: 0.78, green: 0.14, blue: 0.45)], startPoint: .leading, endPoint: .trailing))
                .frame(height: 260)
                .offset(y: 150)
                .blur(radius: 70)
                .opacity((scheme == .dark ? 0.5 : 0.38) * intensity)
            dots
        }
        .frame(height: 340)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var dots: some View {
        TimelineView(.animation(minimumInterval: 1 / 30)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            Canvas { ctx, size in
                let spacing: CGFloat = 9
                let rows = Int(size.height / spacing)
                let cols = Int(size.width / spacing) + 1
                let dark = scheme == .dark
                for r in 0..<rows {
                    let y = size.height - CGFloat(r) * spacing
                    let rise = Double(r) / Double(max(rows, 1))
                    for c in 0..<cols {
                        let x = CGFloat(c) * spacing + (r.isMultiple(of: 2) ? spacing / 2 : 0)
                        let wave = sin(Double(c) * 0.21 + t * 0.9) * 0.08 + sin(Double(r) * 0.17 - t * 0.6) * 0.06
                        let strength = max(0, (1 - rise * 1.35 + wave) * intensity)
                        if strength < 0.04 { continue }
                        let hue = Double(c) / Double(cols)
                        let color = hue < 0.33 ? Color(red: 1, green: 0.5, blue: 0.28)
                            : hue < 0.7 ? Look.ember : Color(red: 0.75, green: 0.12, blue: 0.42)
                        let d = 1.2 + 2.6 * strength
                        let rect = CGRect(x: x - d / 2, y: y - d / 2, width: d, height: d)
                        ctx.fill(Path(ellipseIn: rect), with: .color(color.opacity((dark ? 0.85 : 0.75) * strength)))
                    }
                }
            }
            .blur(radius: 0.4)
            .mask(LinearGradient(colors: [.clear, .black.opacity(0.9), .black], startPoint: .top, endPoint: .bottom))
        }
    }
}
