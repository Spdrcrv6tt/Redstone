import SwiftUI

/// A new chat: the mark and a greeting in the flame gradient, set left like a page's first line.
/// Quick starts and the composer sit below it in the floating bar.
struct HomeView: View {
    let chat: ChatStore
    @Environment(SettingsStore.self) private var settings
    @State private var appeared = false

    private var firstName: String? {
        guard let n = settings.shared.displayName?.trimmingCharacters(in: .whitespaces), !n.isEmpty else { return nil }
        return n.split(separator: " ").first.map(String.init)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            RedstoneMark()
                .frame(width: 30, height: 30)
                .padding(.bottom, 14)
            Text(firstName.map { "Hi \($0)" } ?? "Hi there")
                .foregroundStyle(Look.flame)
            Text("What should we work on?")
                .foregroundStyle(.tertiary)
        }
        .font(.largeTitle.weight(.semibold))
        .multilineTextAlignment(.leading)
        .frame(maxWidth: 560, alignment: .leading)
        .padding(.horizontal, 28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .offset(y: appeared ? -36 : -24)
        .opacity(appeared ? 1 : 0)
        .onAppear { withAnimation(.smooth(duration: 0.6)) { appeared = true } }
        .accessibilityElement(children: .combine)
    }
}

/// A halftone field of ember dots, densest at the bottom, breathing slowly behind the composer.
/// Redstone's take on the glow assistant apps put behind their input. The dots are drawn once; only the
/// layer's opacity and height animate, so it costs next to nothing while you type or a reply streams.
struct EmberGlow: View {
    var intensity: Double = 1
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var breathe = false

    var body: some View {
        ZStack(alignment: .bottom) {
            // A soft wash of colour under the dots, so the glow reads in light mode too.
            Ellipse()
                .fill(Look.flame)
                .frame(height: 260)
                .offset(y: 150)
                .blur(radius: 70)
                .opacity((scheme == .dark ? 0.5 : 0.36) * intensity)
            Dots(intensity: intensity, dark: scheme == .dark)
                .mask(LinearGradient(colors: [.clear, .black.opacity(0.9), .black], startPoint: .top, endPoint: .bottom))
        }
        .frame(height: 340)
        .scaleEffect(x: 1, y: breathe ? 1.06 : 0.97, anchor: .bottom)
        .opacity(breathe ? 1 : 0.8)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 3.4).repeatForever(autoreverses: true)) { breathe = true }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private struct Dots: View, Equatable {
        let intensity: Double
        let dark: Bool

        var body: some View {
            Canvas { ctx, size in
                let spacing: CGFloat = 9
                let rows = Int(size.height / spacing)
                let cols = Int(size.width / spacing) + 1
                for r in 0..<rows {
                    let y = size.height - CGFloat(r) * spacing
                    let rise = Double(r) / Double(max(rows, 1))
                    for c in 0..<cols {
                        let x = CGFloat(c) * spacing + (r.isMultiple(of: 2) ? spacing / 2 : 0)
                        let wave = sin(Double(c) * 0.21) * 0.08 + sin(Double(r) * 0.17) * 0.06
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
        }
    }
}
