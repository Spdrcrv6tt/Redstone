import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The floating Liquid Glass composer. A capsule for a quick question; it grows into a rounded card with
/// a mode chip, attachments and options for longer text, images and web searches.
struct ComposerView: View {
    @Bindable var chat: ChatStore
    @Bindable var composer: ComposerModel
    var openLive: () -> Void
    @Environment(SettingsStore.self) private var settings
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var dictation = Dictation()
    @State private var dictationBase = ""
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

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let notice = composer.notice {
                Text(notice).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 20)
            }
            GlassEffectContainer(spacing: 12) {
                Group {
                    if composer.isExpanded { expanded } else { compact }
                }
                .glassEffect(.regular, in: .rect(cornerRadius: composer.isExpanded ? 28 : 30))
                .glassEffectID("composer", in: glass)
            }
            .animation(.smooth(duration: 0.28), value: composer.isExpanded)
            .padding(.horizontal, 14)
        }
        .padding(.bottom, 4)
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
        .onChange(of: dictation.transcript) { _, t in
            if dictation.isRecording { composer.text = dictationBase.isEmpty ? t : dictationBase + " " + t }
        }
        .onChange(of: composer.focusTick) { _, _ in focused = true }
    }

    // MARK: Layouts

    private var compact: some View {
        HStack(spacing: 8) {
            plusMenu
            field.padding(.vertical, 14)
            micButton
            trailingButton
        }
        .padding(.leading, 8)
        .padding(.trailing, 8)
        .frame(minHeight: 60)
    }

    private var expanded: some View {
        VStack(alignment: .leading, spacing: 10) {
            if composer.mode != .chat || !composer.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if composer.mode != .chat { modeChip }
                        ForEach(composer.attachments) { attachmentChip($0) }
                    }
                }
            }
            field
                .padding(.horizontal, 6)
            HStack(spacing: 8) {
                plusMenu
                if composer.mode == .image { imageOptions }
                Spacer(minLength: 0)
                micButton
                trailingButton
            }
        }
        .padding(12)
    }

    private var field: some View {
        TextField(placeholder, text: $composer.text, axis: .vertical)
            .font(.body)
            .lineLimit(1...8)
            .focused($focused)
            .submitLabel(.return)
            .accessibilityLabel("Message")
    }

    // MARK: Controls

    private var plusMenu: some View {
        Button { composer.showTools = true } label: {
            Image(systemName: "plus")
                .font(.system(size: 20, weight: .regular))
                .frame(width: 40, height: 40)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Add and tools")
        .sheet(isPresented: $composer.showTools) { ToolsSheet(composer: composer) }
    }

    @ViewBuilder private var micButton: some View {
        if chat.live == nil {
            Button {
                if dictation.isRecording {
                    dictation.stop()
                } else {
                    dictationBase = composer.text.trimmed
                    Task { if let problem = await dictation.start() { composer.notice = problem } }
                }
            } label: {
                Image(systemName: dictation.isRecording ? "mic.fill" : "mic")
                    .font(.system(size: 19))
                    .foregroundStyle(dictation.isRecording ? Look.ember : .primary)
                    .symbolEffect(.pulse, isActive: dictation.isRecording)
                    .frame(width: 40, height: 40)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(dictation.isRecording ? "Stop dictation" : "Dictate")
        }
    }

    @ViewBuilder private var trailingButton: some View {
        if chat.live != nil {
            AccentCircleButton(systemImage: "stop.fill", label: "Stop") { chat.stop() }
                .glassEffectID("action", in: glass)
        } else if canSend {
            AccentCircleButton(systemImage: "arrow.up", label: composer.mode == .image ? "Create image" : "Send", action: submit)
                .glassEffectID("action", in: glass)
                .keyboardShortcut(.return, modifiers: .command)
        } else {
            AccentCircleButton(systemImage: "waveform", label: "Talk live", action: openLive)
                .glassEffectID("action", in: glass)
        }
    }

    private var modeChip: some View {
        let (title, icon) = composer.mode == .image ? ("Image", "photo.badge.plus") : ("Web search", "globe")
        return Button {
            withAnimation(.smooth) { composer.mode = .chat }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: icon)
                Text(title).fontWeight(.medium)
                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
            }
            .font(.subheadline)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Look.bubble, in: Capsule())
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
                optionPill(settings.imageAspect.capitalized, "aspectratio")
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
        .padding(.vertical, 8)
        .overlay(Capsule().stroke(Look.hairline, lineWidth: 1))
    }

    private func attachmentChip(_ a: PendingAttachment) -> some View {
        ZStack(alignment: .topTrailing) {
            Group {
                if let preview = a.preview {
                    Image(uiImage: preview).resizable().scaledToFill().frame(width: 64, height: 64)
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        Image(systemName: "doc.text").foregroundStyle(.secondary)
                        Text(a.path ?? a.name).font(.caption2.monospaced()).lineLimit(2)
                    }
                    .padding(8)
                    .frame(width: 120, height: 64, alignment: .topLeading)
                    .background(Look.bubble)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            Button {
                withAnimation(.smooth) { composer.attachments.removeAll { $0.id == a.id } }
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
        if dictation.isRecording { dictation.stop() }
        let text = composer.text
        let files = composer.attachments
        let mode = composer.mode
        withAnimation(.smooth) { composer.reset() }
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
        withAnimation(.smooth) {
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
                withAnimation(.smooth) {
                    composer.attachments.append(PendingAttachment(name: url.lastPathComponent, mimeType: type?.preferredMIMEType ?? "text/plain", kind: "text", data: string, size: data.count))
                }
            } else {
                skipped.append(url.lastPathComponent)
            }
        }
        if !skipped.isEmpty { composer.notice = "Not attached (not text or an image, or over 1 MB): " + skipped.joined(separator: ", ") }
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
