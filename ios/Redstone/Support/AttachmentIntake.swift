import PDFKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Turns picked photos, camera shots and files into attachments for the composer. Images are resized to 2048 px
/// JPEG; text files, PDFs (their text) and RTF go as text; anything else is named in a notice instead.
@MainActor
enum AttachmentIntake {
    /// Text the server takes per file (it allows 1.5 MB).
    static let maxText = 1_400_000

    struct Result {
        var attachments: [PendingAttachment] = []
        var skipped: [String] = []
    }

    nonisolated static func image(_ image: UIImage, name: String) -> PendingAttachment? {
        let resized = image.resizedToFit(2048)
        guard let jpeg = resized.jpegData(compressionQuality: 0.85) else { return nil }
        let jpegName = (name as NSString).deletingPathExtension + ".jpg"
        return PendingAttachment(name: jpegName, mimeType: "image/jpeg", kind: "image", data: jpeg.base64EncodedString(), preview: resized.thumbnail(160), size: jpeg.count)
    }

    static func photos(_ items: [PhotosPickerItem]) async -> Result {
        var out = Result()
        for (i, item) in items.enumerated() {
            let name = items.count > 1 ? "Photo \(i + 1).jpg" : "Photo.jpg"
            // Data loads any format the library holds (HEIC included); iCloud photos download first.
            if let data = try? await item.loadTransferable(type: Data.self), let a = await imageInBackground(data, name: name) {
                out.attachments.append(a)
            } else {
                out.skipped.append(name)
            }
        }
        return out
    }

    static func files(_ urls: [URL]) async -> Result {
        var out = Result()
        for url in urls {
            let name = url.lastPathComponent
            guard let data = await read(url) else { out.skipped.append(name); continue }
            let type = UTType(filenameExtension: url.pathExtension)
            if type?.conforms(to: .image) == true, let a = await imageInBackground(data, name: name) {
                out.attachments.append(a)
            } else if let text = await textInBackground(data, type: type), !text.trimmed.isEmpty, text.utf8.count <= maxText {
                let isPlain = type?.conforms(to: .pdf) == true || type?.conforms(to: .rtf) == true
                out.attachments.append(PendingAttachment(name: name, mimeType: isPlain ? "text/plain" : type?.preferredMIMEType ?? "text/plain", kind: "text", data: text, size: text.utf8.count))
            } else {
                out.skipped.append(name)
            }
        }
        return out
    }

    // Decoding, resizing and encoding a few large photos, or reading a long PDF's text, took a visible moment on the
    // main thread, so they run off it.
    private static func imageInBackground(_ data: Data, name: String) async -> PendingAttachment? {
        await Task.detached(priority: .userInitiated) {
            guard let picked = UIImage(data: data) else { return nil }
            return AttachmentIntake.image(picked, name: name)
        }.value
    }

    private static func textInBackground(_ data: Data, type: UTType?) async -> String? {
        await Task.detached(priority: .userInitiated) { AttachmentIntake.text(from: data, type: type) }.value
    }

    /// The file's bytes, read through a file coordinator so a file that lives in iCloud is downloaded first.
    private static func read(_ url: URL) async -> Data? {
        await Task.detached(priority: .userInitiated) {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            var data: Data?
            var error: NSError?
            NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &error) { readable in
                data = try? Data(contentsOf: readable)
            }
            return data ?? (try? Data(contentsOf: url))
        }.value
    }

    /// Text for a file: a PDF's text, RTF as plain text, or the file decoded as UTF-8, UTF-16 or Windows Latin.
    nonisolated static func text(from data: Data, type: UTType?) -> String? {
        if type?.conforms(to: .pdf) == true || data.starts(with: Array("%PDF".utf8)) {
            guard let pdf = PDFDocument(data: data) else { return nil }
            var pages: [String] = []
            for i in 0..<pdf.pageCount {
                if let s = pdf.page(at: i)?.string, !s.trimmed.isEmpty { pages.append(s) }
            }
            return pages.isEmpty ? nil : pages.joined(separator: "\n\n")
        }
        if type?.conforms(to: .rtf) == true,
           let rtf = try? NSAttributedString(data: data, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil) {
            return rtf.string
        }
        if let s = String(data: data, encoding: .utf8) { return s }
        if data.starts(with: [0xFF, 0xFE]) || data.starts(with: [0xFE, 0xFF]), let s = String(data: data, encoding: .utf16) { return s }
        // Binary files have NUL bytes; old Windows text files don't, and decode as Windows Latin.
        guard data.prefix(8192).contains(0) == false else { return nil }
        return String(data: data, encoding: .windowsCP1252)
    }
}

/// The composer's photo picker, camera and file importer. They hang off the chat screen rather than the floating
/// composer, and each opens a moment after it is asked for, once the "+" menu has finished closing: asked for
/// while the menu was still animating away, a picker could be dropped without opening.
struct AttachmentPickers: ViewModifier {
    @Bindable var chat: ChatStore
    @Bindable var composer: ComposerModel
    @State private var photoItems: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: $composer.showPhotos, selection: $photoItems, maxSelectionCount: 6, matching: .images)
            .onChange(of: photoItems) { _, items in
                guard !items.isEmpty else { return }
                photoItems = []
                Task { add(await AttachmentIntake.photos(items)) }
            }
            .fullScreenCover(isPresented: $composer.showCamera) {
                CameraPicker { image in
                    if let a = AttachmentIntake.image(image, name: "Photo.jpg") { add(.init(attachments: [a])) }
                }
                .ignoresSafeArea()
            }
            .fileImporter(isPresented: $composer.showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                switch result {
                case .success(let urls):
                    Task { add(await AttachmentIntake.files(urls)) }
                case .failure(let error):
                    composer.notice = "Couldn't open that file: \(error.localizedDescription)"
                }
            }
    }

    private func add(_ result: AttachmentIntake.Result) {
        if result.attachments.contains(where: { $0.kind == "image" }), chat.currentModel?.canSee == false {
            composer.notice = "\(chat.currentModelName) can't see images. Pick a model that lists images in its details."
        }
        if !result.attachments.isEmpty {
            withAnimation(Look.morph) { composer.attachments.append(contentsOf: result.attachments) }
        }
        if !result.skipped.isEmpty {
            composer.notice = "Couldn't attach " + result.skipped.joined(separator: ", ") + ". Redstone takes photos, PDFs and text or code files up to about 1 MB of text."
        }
    }
}

extension View {
    func attachmentPickers(chat: ChatStore, composer: ComposerModel) -> some View {
        modifier(AttachmentPickers(chat: chat, composer: composer))
    }
}
