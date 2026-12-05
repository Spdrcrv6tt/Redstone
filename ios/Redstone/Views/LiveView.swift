import SwiftUI

/// Live voice chat, as a pill in place of the composer: listen, send when you pause, read the reply
/// aloud, listen again. Everything said shows up in the conversation as ordinary messages.
struct LiveBar: View {
    let chat: ChatStore
    var end: () -> Void
    @State private var dictation = Dictation()
    @State private var phase: Phase = .starting
    @State private var heard = ""
    @State private var problem: String?
    @State private var muted = false
    @State private var lastChange = Date()
    @State private var waitingFor = 0

    enum Phase: Equatable { case starting, listening, thinking, speaking }

    var body: some View {
        VStack(spacing: 10) {
            Text(problem ?? (heard.isEmpty ? statusText : heard))
                .font(.subheadline)
                .foregroundStyle(problem == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(Look.ember))
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
                .contentTransition(.opacity)
                .animation(.smooth, value: heard)

            GlassEffectContainer(spacing: 14) {
                HStack(spacing: 14) {
                    Button {
                        muted.toggle()
                        if muted { dictation.stop() } else if phase == .listening || phase == .starting { Task { await listen() } }
                    } label: {
                        Image(systemName: muted ? "mic.slash.fill" : "mic.fill")
                            .font(.system(size: 20))
                            .frame(width: 58, height: 58)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: Circle())
                    .accessibilityLabel(muted ? "Unmute" : "Mute")

                    Waveform(phase: phase, muted: muted)
                        .frame(height: 58)
                        .frame(maxWidth: .infinity)
                        .glassEffect(.regular.tint(Look.ember.opacity(0.85)), in: Capsule())
                        .accessibilityLabel(statusText)

                    Button {
                        stopAll()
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
        .task { await listen() }
        .onChange(of: dictation.transcript) { _, t in
            heard = t
            lastChange = Date()
        }
        .onChange(of: chat.finishCount) { _, n in
            guard phase == .thinking, n >= waitingFor else { return }
            speakReply()
        }
        .onDisappear { stopAll() }
    }

    private var statusText: String {
        if muted { return "Muted" }
        switch phase {
        case .starting: return "Starting Live"
        case .listening: return "Listening"
        case .thinking: return "Thinking"
        case .speaking: return "Speaking"
        }
    }

    private func listen() async {
        guard !muted else { return }
        heard = ""
        if let p = await dictation.start() {
            problem = p
            return
        }
        problem = nil
        phase = .listening
        lastChange = Date()
        // Send after a pause of about 1.4 s once something has been said.
        while dictation.isRecording, phase == .listening {
            try? await Task.sleep(for: .milliseconds(250))
            if !heard.trimmed.isEmpty, Date().timeIntervalSince(lastChange) > 1.4 {
                dictation.stop()
                let text = heard
                heard = ""
                phase = .thinking
                waitingFor = chat.finishCount + 1
                await chat.send(text, attachments: [])
                return
            }
        }
    }

    private func speakReply() {
        guard let reply = chat.messages.last(where: { !$0.isUser }), !reply.content.isEmpty else {
            Task { await listen() }
            return
        }
        phase = .speaking
        Speaker.shared.speak(reply.content, id: reply.id) {
            Task { @MainActor in
                if phase == .speaking { await listen() }
            }
        }
    }

    private func stopAll() {
        dictation.stop()
        Speaker.shared.stop()
        if chat.live != nil, phase == .thinking { chat.stop() }
    }
}

/// Bars that breathe with the conversation: slow while listening, busy while thinking, tall while speaking.
private struct Waveform: View {
    let phase: LiveBar.Phase
    let muted: Bool

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: 4) {
                ForEach(0..<9) { i in
                    let speed = phase == .speaking ? 7.0 : phase == .thinking ? 4.0 : 2.2
                    let amp = muted ? 0.08 : phase == .speaking ? 0.85 : phase == .thinking ? 0.45 : 0.3
                    let h = 0.18 + amp * (0.5 + 0.5 * sin(t * speed + Double(i) * 0.8))
                    Capsule()
                        .fill(.white)
                        .frame(width: 4, height: 34 * h)
                }
            }
        }
        .accessibilityHidden(true)
    }
}
