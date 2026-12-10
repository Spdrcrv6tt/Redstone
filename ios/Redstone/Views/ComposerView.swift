import SwiftUI

/// The floating composer, in two shapes. At rest it is one slim glass capsule: "+", the field, the mic and the
/// voice button. Typing (or with anything attached) it opens into a card: the text across the top, and under it
/// "+", the model and its reasoning level, the mic, and one action that turns from Live into Send into Stop.
/// In Live the card gives way to the Live bar (mute, the voice wave, end).
struct ComposerView: View {
    @Bindable var chat: ChatStore
    @Bindable var composer: ComposerModel
    @Binding var liveMode: Bool
    @Environment(SettingsStore.self) private var settings
    @State private var dictation = Dictation()
    @FocusState private var focused: Bool
    @Namespace private var glass

    private var canSend: Bool {
        composer.mode == .image ? !composer.text.trimmed.isEmpty : (!composer.text.trimmed.isEmpty || !composer.attachments.isEmpty)
    }

    private var placeholder: String {
        switch composer.mode {
        case .image: return "Describe your image"
        case .search: return "Search the web for..."
        case .chat: return chat.messages.isEmpty ? "Ask Redstone" : "Reply to Redstone"
        }
    }

    private var hasAccessories: Bool { composer.mode != .chat || !composer.attachments.isEmpty }

    /// The open card rather than the slim capsule.
    private var expanded: Bool { focused || !composer.text.isEmpty || hasAccessories || dictation.isActive }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice = composer.notice, !liveMode {
                Text(notice)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 20)
                    .transition(.opacity)
            }
            if liveMode {
                // Live brings its own glass and side inset, so it takes the card's place whole.
                LiveBar(chat: chat) { withAnimation(Look.morph) { liveMode = false } }
                    .padding(.horizontal, -8)
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottom)))
            } else {
                GlassEffectContainer(spacing: 16) { inputRow }
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottom)))
            }
        }
        .padding(.horizontal, expanded || liveMode ? 8 : 16)
        .padding(.bottom, 6)
        .animation(Look.morph, value: expanded)
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
        .onChange(of: dictation.problem) { _, problem in
            if let problem { composer.notice = problem }
        }
        .onChange(of: composer.focusTick) { _, _ in focused = true }
        .onChange(of: liveMode) { _, live in
            if live {
                focused = false
                dictation.cancel()
            }
        }
        // Leaving the chat (another chat, Redstone Code) ends dictation, so the mic never stays on unseen and
        // nothing lands in a box that isn't on screen. The box keeps what was heard. `moves`, not `selectedId`:
        // a new chat gets its id when the first reply starts, and dictating a follow-up then must go on.
        .onChange(of: chat.moves) { _, _ in dictation.cancel() }
        .onDisappear { dictation.cancel() }
    }

    // MARK: Layout

    private var inputRow: some View {
        card.glassEffectID("center", in: glass)
    }

    /// One piece of interactive glass. Open: attachments and modes on top, the text across the full width, and the
    /// controls in a row along the bottom, so long messages read as lines, not a narrow column. At rest: one row.
    /// The field keeps its place in the view tree between the two (only the layout changes), so a tap on the
    /// slim field opens the card without dropping the keyboard.
    private var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            if hasAccessories {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if composer.mode != .chat { modeChip }
                        if composer.mode == .image { imageOptions }
                        ForEach(composer.attachments) { attachmentChip($0) }
                    }
                    .padding(.horizontal, 14)
                    .padding(.top, 12)
                }
                .fixedSize(horizontal: false, vertical: true)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            if dictation.isActive {
                // While dictating, the words as they're heard take the field's place, and cancel, the waveform
                // and done take the buttons'.
                DictationTranscript(dictation: dictation)
                    .padding(.horizontal, 18)
                    .padding(.top, hasAccessories ? 12 : 16)
                    .padding(.bottom, 8)
                    .transition(.opacity)
                DictationControls(dictation: dictation)
                    .padding(.horizontal, 8)
                    .padding(.bottom, 8)
                    .transition(.opacity)
            } else {
                let layout = expanded ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 8))
                layout {
                    if !expanded { addMenu }
                    TextField(placeholder, text: $composer.text, axis: .vertical)
                        .font(.system(size: 17))
                        .lineLimit(expanded ? 1...8 : 1...1)
                        .id(composer.fieldID)
                        .focused($focused)
                        .padding(.horizontal, expanded ? 4 : 2)
                        .padding(.top, expanded ? (hasAccessories ? 4 : 8) : 0)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityLabel("Message")
                    if expanded {
                        HStack(spacing: 8) {
                            addMenu
                            modelPill
                            Spacer(minLength: 0)
                            micButton
                            actionButton
                        }
                    } else {
                        micButton
                        actionButton
                    }
                }
                .padding(.horizontal, 10)
                .padding(.top, expanded && !hasAccessories ? 8 : 10)
                .padding(.bottom, 10)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect(cornerRadius: 28, style: .continuous))
        .onTapGesture { focused = true }
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 28, style: .continuous))
        .animation(Look.morph, value: hasAccessories)
        .animation(.smooth(duration: 0.25), value: dictation.isActive)
    }

    // MARK: Controls

    private var addMenu: some View {
        Menu {
            Section {
                Button { composer.open(.photos) } label: { Label("Photos", systemImage: "photo.on.rectangle") }
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { composer.open(.camera) } label: { Label("Camera", systemImage: "camera") }
                }
                Button { composer.open(.files) } label: { Label("Files and code", systemImage: "folder") }
            }
            Section {
                Toggle(isOn: modeBinding(.image)) { Label("Create an image", systemImage: "photo.badge.plus") }
                Toggle(isOn: modeBinding(.search)) { Label("Search the web", systemImage: "globe") }
            }
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 19, weight: .regular))
                .foregroundStyle(.primary)
                .frame(width: Self.control, height: Self.control)
                .background(Look.control, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(PressScale())
        .accessibilityLabel("Add")
    }

    /// The round controls' size.
    private static let control: CGFloat = 36

    /// The model and how hard it thinks ("Qwen4 Medium"), opening the model menu.
    private var modelPill: some View {
        let name = chat.currentModel.map(ModelNames.short) ?? ModelNames.short(name: chat.currentModelName)
        // "Medium" for a model with levels; "Thinking" for one that only turns it on or off.
        let level: String? = chat.currentModel.flatMap { m in m.thinkLevels.isEmpty ? nil : settings.think(for: m) }.flatMap { l in
            if case .flag(let on) = l { return on ? "Thinking" : nil }
            return l.label
        }
        return Menu {
            ModelMenuItems(chat: chat)
        } label: {
            HStack(spacing: 5) {
                Text(name).foregroundStyle(.primary)
                if let level { Text(level).foregroundStyle(Look.muted) }
            }
            .font(.system(size: 15, weight: .medium))
            .lineLimit(1)
            .padding(.horizontal, 15)
            .frame(height: Self.control)
            .background(Look.control, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(PressScale())
        .accessibilityLabel("Model: \(chat.currentModelName)")
    }

    private func modeBinding(_ mode: ComposerModel.Mode) -> Binding<Bool> {
        Binding(
            get: { composer.mode == mode },
            set: { on in
                withAnimation(Look.morph) { composer.mode = on ? mode : .chat }
                if on { composer.focusTick += 1 }
            })
    }

    @ViewBuilder private var micButton: some View {
        if !chat.liveActive {
            Button {
                guard !dictation.isActive else { return }
                // Whatever is typed stays, and the dictated text goes after it.
                focused = false
                let composer = composer
                Task {
                    let problem = await dictation.start(api: chat.api, conversationId: chat.selectedId, settings: chat.dictationSettings(),
                                                        base: composer.text.trimmed) { composer.text = $0 }
                    if let problem { composer.notice = problem }
                }
            } label: {
                DictationIcon(dictation: dictation, side: Self.control, prominent: true)
                    .background(Look.control, in: Circle())
            }
            .buttonStyle(PressScale())
            .disabled(dictation.phase == .finishing)
            .accessibilityLabel(dictation.buttonLabel)
        }
    }

    private var action: (symbol: String, label: String) {
        if chat.liveActive { return ("stop.fill", "Stop") }
        if canSend { return ("arrow.up", composer.mode == .image ? "Create image" : "Send") }
        return ("waveform", "Talk live")
    }

    /// Live, Send or Stop: one solid circle whose symbol morphs between the three: the voice button in the page's
    /// strongest contrast at rest, ember to send. It sits inside the glass, so it is solid rather than glass (glass
    /// is never layered on glass), like the send button inside the system's own glass fields.
    private var actionButton: some View {
        let send = canSend && !chat.liveActive
        return Button(action: primaryAction) {
            Image(systemName: action.symbol)
                .font(.system(size: send ? 17 : 16, weight: .bold))
                .foregroundStyle(send ? AnyShapeStyle(.white) : AnyShapeStyle(Look.canvas))
                .frame(width: Self.control, height: Self.control)
                .background(send ? AnyShapeStyle(Look.ember) : AnyShapeStyle(.primary), in: Circle())
                .contentTransition(.symbolEffect(.replace))
                .contentShape(Circle())
        }
        .buttonStyle(PressScale())
        .animation(.snappy(duration: 0.25), value: action.symbol)
        .accessibilityLabel(action.label)
        .accessibilityIdentifier("composer.action")
        .keyboardShortcut(.return, modifiers: .command)
    }

    private func primaryAction() {
        if chat.liveActive {
            chat.stop()
        } else if canSend {
            submit()
        } else {
            withAnimation(Look.morph) { liveMode = true }
        }
    }

    private var modeChip: some View {
        let (title, icon) = composer.mode == .image ? ("Image", "photo.badge.plus") : ("Web search", "globe")
        return Button {
            withAnimation(Look.morph) { composer.mode = .chat }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: icon)
                Text(title)
                Image(systemName: "xmark").font(.caption2.weight(.bold)).opacity(0.7)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Look.ember)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(Look.ember.opacity(0.12), in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove \(title) mode")
    }

    private var imageOptions: some View {
        HStack(spacing: 8) {
            Menu {
                Picker("Model", selection: Binding(get: { settings.imageQuality }, set: { settings.shared.imageQuality = $0 })) {
                    Text("Photo, about 2 min").tag("photo")
                    Text("Fast, about 1 min").tag("fast")
                }
            } label: {
                optionPill(settings.imageQuality == "photo" ? "Photo" : "Fast", "camera.aperture")
            }
            Menu {
                Picker("Shape", selection: Binding(get: { settings.imageAspect }, set: { settings.shared.imageAspect = $0 })) {
                    Text("Square").tag("square")
                    Text("Portrait").tag("portrait")
                    Text("Landscape").tag("landscape")
                    Text("Wide 16:9").tag("wide")
                    Text("Ultrawide").tag("ultrawide")
                }
            } label: {
                optionPill(settings.imageAspect == "wide" ? "Wide" : settings.imageAspect.capitalized, "aspectratio")
            }
        }
    }

    private func optionPill(_ text: String, _ icon: String) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
            Text(text)
            Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
        }
        .font(.footnote.weight(.medium))
        .foregroundStyle(.primary)
        .padding(.horizontal, 11)
        .padding(.vertical, 7)
        .background(Look.bubble.opacity(0.8), in: Capsule())
    }

    private func attachmentChip(_ a: PendingAttachment) -> some View {
        ZStack(alignment: .topTrailing) {
            Group {
                if let preview = a.preview {
                    Image(uiImage: preview).resizable().scaledToFill().frame(width: 58, height: 58)
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        Image(systemName: "doc.text").foregroundStyle(.secondary)
                        Text(a.path ?? a.name).font(.caption2.monospaced()).lineLimit(2)
                    }
                    .padding(8)
                    .frame(width: 116, height: 58, alignment: .topLeading)
                    .background(Look.bubble)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            Button {
                withAnimation(Look.morph) { composer.attachments.removeAll { $0.id == a.id } }
            } label: {
                Image(systemName: "xmark.circle.fill").font(.system(size: 18)).symbolRenderingMode(.palette)
                    .foregroundStyle(.white, .black.opacity(0.6))
            }
            .buttonStyle(.plain)
            .offset(x: 6, y: -6)
            .accessibilityLabel("Remove \(a.name)")
        }
        .padding(.top, 6)
        .padding(.trailing, 6)
    }

    // MARK: Actions

    private func submit() {
        dictation.cancel()
        // Put the keyboard away on send, so the reply has the screen.
        focused = false
        let text = composer.text
        let files = composer.attachments
        let mode = composer.mode
        withAnimation(Look.morph) { composer.reset() }
        switch mode {
        case .image:
            chat.createImage(text)
        case .search:
            Task { await chat.send(text, attachments: files, searchFirst: true) }
        case .chat:
            Task { await chat.send(text, attachments: files) }
        }
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

extension UIImage {
    func resizedToFit(_ side: CGFloat) -> UIImage {
        let scale = min(1, side / max(size.width, size.height))
        guard scale < 1 else { return self }
        let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in draw(in: CGRect(origin: .zero, size: target)) }
    }

    func thumbnail(_ side: CGFloat) -> UIImage { resizedToFit(side) }
}
