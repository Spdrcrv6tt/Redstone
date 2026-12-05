import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct ComposerView: View {
    @Bindable var chat: ChatStore
    @Environment(SettingsStore.self) private var settings
    @State private var text = ""
    @State private var attachments: [PendingAttachment] = []
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showPhotos = false
    @State private var showCamera = false
    @State private var showFiles = false
    @State private var imageMode = false
    @State private var dictation = Dictation()
    @State private var dictationBase = ""
    @State private var notice: String?
    @FocusState private var focused: Bool

    private var canSend: Bool {
        imageMode ? !text.trimmed.isEmpty : (!text.trimmed.isEmpty || !attachments.isEmpty)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice {
                Text(notice).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 4)
            }
            if !attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(attachments) { a in chip(a) }
                    }
                }
            }
            if imageMode {
                imageOptions
            }
            HStack(alignment: .bottom, spacing: 10) {
                addMenu
                TextField(imageMode ? "Describe the image" : "Message", text: $text, axis: .vertical)
                    .lineLimit(1...8)
                    .focused($focused)
                    .padding(.vertical, 8)
                    .accessibilityLabel(imageMode ? "Image description" : "Message")
                trailingButton
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar, in: RoundedRectangle(cornerRadius: 22))
        .overlay(RoundedRectangle(cornerRadius: 22).stroke(Color(.separator).opacity(0.5), lineWidth: 0.5))
        .padding(.horizontal, 10)
        .padding(.bottom, 6)
        .frame(maxWidth: 780)
        .frame(maxWidth: .infinity)
        .photosPicker(isPresented: $showPhotos, selection: $photoItems, maxSelectionCount: 6, matching: .images)
        .onChange(of: photoItems) { _, items in
            Task { await addPhotos(items) }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image in addImage(image, name: "Photo.jpg") }.ignoresSafeArea()
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { addFiles(urls) }
        }
        .onChange(of: dictation.transcript) { _, t in
            if dictation.isRecording { text = dictationBase.isEmpty ? t : dictationBase + " " + t }
        }
    }

    // MARK: Pieces

    private var addMenu: some View {
        Menu {
            Section {
                Button { showPhotos = true } label: { Label("Photos", systemImage: "photo.on.rectangle") }
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { showCamera = true } label: { Label("Camera", systemImage: "camera") }
                }
                Button { showFiles = true } label: { Label("Files", systemImage: "folder") }
            }
            Section {
                Picker(selection: Binding(get: { settings.searchMode }, set: { settings.shared.searchMode = $0 })) {
                    Text("Auto, the model decides").tag("auto")
                    Text("Search every message").tag("always")
                    Text("Off").tag("off")
                } label: {
                    Label("Web search", systemImage: "globe")
                }
                .pickerStyle(.menu)
                Toggle(isOn: Binding(get: { settings.imageTool }, set: { settings.shared.imageTool = $0 })) {
                    Label("Let the model create images", systemImage: "wand.and.stars")
                }
            }
            Section {
                Toggle(isOn: $imageMode.animation(.snappy)) {
                    Label("Create an image", systemImage: "photo.badge.plus")
                }
            }
        } label: {
            Image(systemName: imageMode ? "photo.badge.plus" : "plus")
                .font(.system(size: 17, weight: .semibold))
                .frame(width: 34, height: 34)
                .background(Color(.tertiarySystemFill), in: Circle())
        }
        .accessibilityLabel("Add and options")
    }

    @ViewBuilder private var trailingButton: some View {
        if chat.live != nil {
            Button { chat.stop() } label: {
                Image(systemName: "stop.fill")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(Color.redstone, in: Circle())
            }
            .accessibilityLabel("Stop")
        } else if canSend || dictation.isRecording {
            Button(action: submit) {
                Image(systemName: dictation.isRecording ? "stop.fill" : "arrow.up")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(Color.redstone, in: Circle())
            }
            .accessibilityLabel(dictation.isRecording ? "Stop dictation" : imageMode ? "Create image" : "Send")
            .keyboardShortcut(.return, modifiers: .command)
        } else {
            Button {
                dictationBase = text.trimmed
                Task {
                    if let problem = await dictation.start() { notice = problem }
                }
            } label: {
                Image(systemName: "mic")
                    .font(.system(size: 17, weight: .semibold))
                    .frame(width: 34, height: 34)
                    .background(Color(.tertiarySystemFill), in: Circle())
            }
            .accessibilityLabel("Dictate")
        }
    }

    private var imageOptions: some View {
        HStack(spacing: 8) {
            Picker("Model", selection: Binding(get: { settings.imageQuality }, set: { settings.shared.imageQuality = $0 })) {
                Text("Photo, about 2 min").tag("photo")
                Text("Fast, about 1 min").tag("fast")
            }
            Picker("Shape", selection: Binding(get: { settings.imageAspect }, set: { settings.shared.imageAspect = $0 })) {
                Text("Square").tag("square")
                Text("Portrait").tag("portrait")
                Text("Landscape").tag("landscape")
                Text("Wide 16:9").tag("wide")
                Text("Ultrawide").tag("ultrawide")
            }
            Spacer()
        }
        .pickerStyle(.menu)
        .font(.footnote)
    }

    private func chip(_ a: PendingAttachment) -> some View {
        HStack(spacing: 6) {
            if let preview = a.preview {
                Image(uiImage: preview).resizable().scaledToFill().frame(width: 30, height: 30).clipShape(RoundedRectangle(cornerRadius: 6))
            } else {
                Image(systemName: "doc.text").foregroundStyle(.secondary)
            }
            Text(a.path ?? a.name).font(.caption.monospaced()).lineLimit(1).frame(maxWidth: 160)
            Button {
                attachments.removeAll { $0.id == a.id }
            } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(a.name)")
        }
        .padding(6)
        .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10))
    }

    // MARK: Actions

    private func submit() {
        if dictation.isRecording {
            dictation.stop()
            return
        }
        let message = text
        let files = attachments
        text = ""
        attachments = []
        notice = nil
        if imageMode {
            chat.createImage(message)
        } else {
            Task { await chat.send(message, attachments: files) }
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
            notice = "\(chat.currentModelName) can't see images. Pick a model that lists images in its details."
        }
        let resized = image.resizedToFit(2048)
        guard let jpeg = resized.jpegData(compressionQuality: 0.85) else { return }
        attachments.append(PendingAttachment(name: name, mimeType: "image/jpeg", kind: "image", data: jpeg.base64EncodedString(), preview: resized.thumbnail(120), size: jpeg.count))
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
                attachments.append(PendingAttachment(name: url.lastPathComponent, mimeType: type?.preferredMIMEType ?? "text/plain", kind: "text", data: string, size: data.count))
            } else {
                skipped.append(url.lastPathComponent)
            }
        }
        if !skipped.isEmpty { notice = "Not attached (not text or an image, or over 1 MB): " + skipped.joined(separator: ", ") }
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
