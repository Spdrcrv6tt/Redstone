import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The floating composer: one wide card of interactive Liquid Glass holding the text, a "+" whose menu
/// has attachments and tools, dictation, and one action that turns from Live into Send into Stop.
/// In Live the card gives way to the Live bar (mute, the voice wave, end).
struct ComposerView: View {
    @Bindable var chat: ChatStore
    @Bindable var composer: ComposerModel
    @Binding var liveMode: Bool
    @Environment(SettingsStore.self) private var settings
    @State private var photoItems: [PhotosPickerItem] = []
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
        case .chat: return "Ask Redstone"
        }
    }

    private var hasAccessories: Bool { composer.mode != .chat || !composer.attachments.isEmpty }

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
                    .padding(.horizontal, -12)
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottom)))
            } else {
                GlassEffectContainer(spacing: 16) { inputRow }
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottom)))
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
        .photosPicker(isPresented: $composer.showPhotos, selection: $photoItems, maxSelectionCount: 6, matching: .images)
        .onChange(of: photoItems) { _, items in Task { await addPhotos(items) } }
        .fullScreenCover(isPresented: $composer.showCamera) {
            CameraPicker { image in addImage(image, name: "Photo.jpg") }.ignoresSafeArea()
        }
        .fileImporter(isPresented: $composer.showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { addFiles(urls) }
        }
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
    }

    // MARK: Layout

    private var inputRow: some View {
        card.glassEffectID("center", in: glass)
    }

    /// One wide card of interactive glass: attachments and modes on top, the text across the full width,
    /// and the controls in a row along the bottom (the layout Gemini uses), so long messages read as
    /// lines, not a narrow column.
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
            TextField(placeholder, text: $composer.text, axis: .vertical)
                .font(.body)
                .lineLimit(1...8)
                .id(composer.fieldID)
                .focused($focused)
                .padding(.horizontal, 18)
                .padding(.top, hasAccessories ? 12 : 16)
                .padding(.bottom, 4)
                .accessibilityLabel("Message")
            HStack(spacing: 4) {
                addMenu
                Spacer(minLength: 0)
                micButton
                actionButton
            }
            .padding(.horizontal, 8)
            .padding(.bottom, 8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect(cornerRadius: 28, style: .continuous))
        .onTapGesture { focused = true }
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 28, style: .continuous))
        .animation(Look.morph, value: hasAccessories)
    }

    // MARK: Controls

    private var addMenu: some View {
        Menu {
            Section {
                Button { composer.showPhotos = true } label: { Label("Photos", systemImage: "photo.on.rectangle") }
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { composer.showCamera = true } label: { Label("Camera", systemImage: "camera") }
                }
                Button { composer.showFiles = true } label: { Label("Files and code", systemImage: "folder") }
            }
            Section {
                Toggle(isOn: modeBinding(.image)) { Label("Create an image", systemImage: "photo.badge.plus") }
                Toggle(isOn: modeBinding(.search)) { Label("Search the web", systemImage: "globe") }
            }
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(.primary)
                .frame(width: 40, height: 40)
                .background(.primary.opacity(0.07), in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(PressScale())
        .accessibilityLabel("Add")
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
                if dictation.isRecording {
                    dictation.stop()
                } else if !dictation.isActive {
                    // Whatever is typed stays, and the dictated text goes after it.
                    let base = composer.text.trimmed
                    let composer = composer
                    Task {
                        let problem = await dictation.start(api: chat.api, conversationId: chat.selectedId, settings: chat.dictationSettings()) { text in
                            composer.text = base.isEmpty ? text : text.isEmpty ? base : base + " " + text
                        }
                        if let problem { composer.notice = problem }
                    }
                }
            } label: {
                DictationIcon(dictation: dictation)
            }
            .buttonStyle(.plain)
            .disabled(dictation.phase == .finishing)
            .accessibilityLabel(dictation.buttonLabel)
        }
    }

    private var action: (symbol: String, label: String) {
        if chat.liveActive { return ("stop.fill", "Stop") }
        if canSend { return ("arrow.up", composer.mode == .image ? "Create image" : "Send") }
        return ("waveform", "Talk live")
    }

    /// Live, Send or Stop: one ember circle whose symbol morphs between the three. It sits inside the
    /// glass card, so it is solid rather than glass (glass is never layered on glass), like the send
    /// button inside the system's own glass fields.
    private var actionButton: some View {
        Button(action: primaryAction) {
            Image(systemName: action.symbol)
                .font(.system(size: 17, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 40, height: 40)
                .background(Look.ember, in: Circle())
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

    private func addPhotos(_ items: [PhotosPickerItem]) async {
        for item in items {
            if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) {
                addImage(image, name: "Photo.jpg")
            }
        }
        photoItems = []
    }

    private func addImage(_ image: UIImage, name: String) {
        if chat.currentModel?.canSee == false {
            composer.notice = "\(chat.currentModelName) can't see images. Pick a model that lists images in its details."
        }
        let resized = image.resizedToFit(2048)
        guard let jpeg = resized.jpegData(compressionQuality: 0.85) else { return }
        withAnimation(Look.morph) {
            composer.attachments.append(PendingAttachment(name: name, mimeType: "image/jpeg", kind: "image", data: jpeg.base64EncodedString(), preview: resized.thumbnail(160), size: jpeg.count))
        }
    }

    private func addFiles(_ urls: [URL]) {
        var skipped: [String] = []
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { skipped.append(url.lastPathComponent); continue }
            let type = UTType(filenameExtension: url.pathExtension)
            if type?.conforms(to: .image) == true, let image = UIImage(data: data) {
                addImage(image, name: url.lastPathComponent)
            } else if data.count <= 1_000_000, let string = String(data: data, encoding: .utf8) {
                withAnimation(Look.morph) {
                    composer.attachments.append(PendingAttachment(name: url.lastPathComponent, mimeType: type?.preferredMIMEType ?? "text/plain", kind: "text", data: string, size: data.count))
                }
            } else {
                skipped.append(url.lastPathComponent)
            }
        }
        if !skipped.isEmpty { composer.notice = "Not attached (not text or an image, or over 1 MB): " + skipped.joined(separator: ", ") }
    }
}

/// Quick starts above the composer on a new chat, each one a real action.
struct SuggestionRow: View {
    @Bindable var composer: ComposerModel
    var openLive: () -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    chip("Create an image", "photo.badge.plus") { setMode(.image) }
                    chip("Search the web", "globe") { setMode(.search) }
                    chip("Ask about a photo", "photo.on.rectangle") { composer.showPhotos = true }
                    chip("Talk live", "waveform") { openLive() }
                }
                .padding(.horizontal, 16)
            }
        }
        .scrollClipDisabled()
    }

    private func setMode(_ mode: ComposerModel.Mode) {
        withAnimation(Look.morph) { composer.mode = mode }
        composer.focusTick += 1
    }

    private func chip(_ title: String, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .font(.subheadline.weight(.medium))
                .padding(.vertical, 2)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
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
