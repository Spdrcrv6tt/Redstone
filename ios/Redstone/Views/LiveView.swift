import SwiftUI

/// Live voice chat, as a pill in place of the composer. The PC hears, decides when you're done, and speaks the
/// reply; you can talk over it. Everything said shows up in the conversation as ordinary messages.
struct LiveBar: View {
    let chat: ChatStore
    var end: () -> Void
    @State private var live: LiveSession
    @Environment(\.scenePhase) private var scenePhase

    init(chat: ChatStore, end: @escaping () -> Void) {
        self.chat = chat
        self.end = end
        _live = State(initialValue: LiveSession(chat: chat))
    }

    var body: some View {
        VStack(spacing: 10) {
            Text(caption)
                .font(.subheadline)
                .foregroundStyle(live.problem == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(Look.ember))
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
                .contentTransition(.opacity)
                .animation(.smooth, value: caption)

            GlassEffectContainer(spacing: 14) {
                HStack(spacing: 14) {
                    Button {
                        live.toggleMute()
                    } label: {
                        Image(systemName: live.muted ? "mic.slash.fill" : "mic.fill")
                            .font(.system(size: 20))
                            .frame(width: 58, height: 58)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: Circle())
                    .accessibilityLabel(live.muted ? "Unmute" : "Mute")

                    Waveform(live: live, mode: waveMode)
                        .frame(height: 58)
                        .frame(maxWidth: .infinity)
                        .contentShape(Capsule())
                        .glassEffect(.regular.tint(Look.ember.opacity(0.85)).interactive(live.canTapWave), in: Capsule())
                        .onTapGesture { live.tapWave() }
                        .accessibilityElement()
                        .accessibilityLabel(waveLabel)
                        .accessibilityAddTraits(live.canTapWave ? .isButton : [])
                        .accessibilityAction { live.tapWave() }

                    Button {
                        live.end()
                        end()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 20, weight: .semibold))
                            .frame(width: 58, height: 58)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: Circle())
                    .accessibilityLabel("End Live")
                }
            }
            .padding(.horizontal, 14)
        }
        .padding(.bottom, 4)
        .task { await live.start() }
        .onDisappear { live.end() }
        .onChange(of: chat.selectedId) { _, id in
            // Opening another chat (or a new one) ends Live in this one.
            guard live.isActive, let current = live.conversationId, id != current else { return }
            live.end()
            end()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { live.becameActive() }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: live.muted)
    }

    private var caption: String {
        if let problem = live.problem { return problem }
        if !live.text.isEmpty { return live.text }
        return statusText
    }

    private var statusText: String {
        switch live.phase {
        case .starting: return "Starting Live"
        case .reconnecting: return "Reconnecting"
        case .paused: return "Paused. Tap the waveform to go on."
        case .failed: return "Live stopped"
        default: break
        }
        if live.muted { return "Muted" }
        switch live.phase {
        case .thinking: return "Thinking"
        case .speaking: return "Speaking"
        default: return "Listening"
        }
    }

    private var waveLabel: String {
        switch live.phase {
        case .speaking: return "Speaking. Tap to stop the reply."
        case .thinking: return "Thinking. Tap to stop the reply."
        default: return statusText
        }
    }

    private var waveMode: Waveform.Mode {
        switch live.phase {
        case .thinking: return .thinking
        case .speaking: return .speaking
        case .listening, .hearing: return live.muted ? .idle : .listening
        default: return .idle
        }
    }
}

/// Bars that follow the conversation: your voice while listening, the reply's while speaking, a slow shimmer
/// while thinking.
private struct Waveform: View {
    enum Mode { case idle, listening, thinking, speaking }
    let live: LiveSession
    let mode: Mode
    private static let shape: [Double] = [0.42, 0.62, 0.8, 0.94, 1, 0.94, 0.8, 0.62, 0.42]

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: mode == .idle)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            let level = live.level
            HStack(spacing: 4) {
                ForEach(0..<9, id: \.self) { i in
                    Capsule()
                        .fill(.white)
                        .frame(width: 4, height: 34 * height(i, t: t, level: level))
                }
            }
        }
        .accessibilityHidden(true)
    }

    private func height(_ i: Int, t: Double, level: Double) -> Double {
        let x = Double(i)
        switch mode {
        case .idle:
            return 0.12
        case .thinking:
            return 0.18 + 0.3 * (0.5 + 0.5 * sin(t * 4 + x * 0.8))
        case .listening, .speaking:
            let breath = 0.05 * (0.5 + 0.5 * sin(t * 2.2 + x * 0.8))
            let wobble = 0.72 + 0.28 * sin(t * (mode == .speaking ? 11 : 8) + x * 1.7)
            return min(1, 0.14 + breath + 0.86 * level * Self.shape[i] * wobble)
        }
    }
}
