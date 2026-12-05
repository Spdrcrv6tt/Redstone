import SwiftUI

/// Redstone's look on iOS 26: true black (or white) canvas, Liquid Glass controls floating over content,
/// one warm accent. Layout follows the conventions of current assistant apps such as Gemini.
enum Look {
    static let canvas = Color(light: 0xFFFFFF, dark: 0x000000)
    static let bubble = Color(light: 0xF0F1F3, dark: 0x232323)
    static let card = Color(light: 0xF5F5F6, dark: 0x161616)
    static let hairline = Color(light: 0xE2E2E5, dark: 0x2C2C2E)
    static let ember = Color(red: 0.94, green: 0.17, blue: 0.18)

    /// The greeting and "Live" orb gradient, in the Redstone mark's reds warmed toward amber.
    static let flame = LinearGradient(
        colors: [Color(red: 1.0, green: 0.48, blue: 0.27), Color(red: 0.94, green: 0.17, blue: 0.18), Color(red: 0.70, green: 0.10, blue: 0.35)],
        startPoint: .leading, endPoint: .trailing)
}

/// A round Liquid Glass icon button, like the menu button in the top bar.
struct GlassIconButton: View {
    let systemImage: String
    let label: String
    var size: CGFloat = 44
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 17, weight: .medium))
                .frame(width: size, height: size)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: Circle())
        .accessibilityLabel(label)
    }
}

/// A filled accent circle (send, Live).
struct AccentCircleButton: View {
    let systemImage: String
    let label: String
    var size: CGFloat = 40
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 16, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: size, height: size)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.tint(Look.ember).interactive(), in: Circle())
        .accessibilityLabel(label)
    }
}

/// A capsule chip with an icon, used for quick actions and mode chips.
struct GlassChip: View {
    let title: String
    let systemImage: String
    var removable = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: systemImage).font(.system(size: 14, weight: .medium))
                Text(title).font(.subheadline.weight(.medium))
                if removable {
                    Image(systemName: "xmark.circle.fill").font(.system(size: 14)).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: Capsule())
        .accessibilityLabel(removable ? "Remove \(title)" : title)
    }
}

/// The Redstone mark turning slowly, shown while the model works (the role Gemini's sparkle plays).
struct ThinkingMark: View {
    var size: CGFloat = 22
    @State private var spin = false

    var body: some View {
        RedstoneMark()
            .frame(width: size, height: size)
            .rotationEffect(.degrees(spin ? 360 : 0))
            .scaleEffect(spin ? 0.9 : 1.05)
            .animation(.easeInOut(duration: 1.6).repeatForever(autoreverses: false), value: spin)
            .onAppear { spin = true }
            .accessibilityHidden(true)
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
