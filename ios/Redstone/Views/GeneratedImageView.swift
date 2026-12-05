import Photos
import SwiftUI

/// An image the model asked ComfyUI for: progress while it renders, then the picture with save and share.
struct GeneratedImageView: View {
    let image: GeneratedImage
    let messageId: String
    let chat: ChatStore
    let live: Bool
    @State private var fullScreen = false
    @State private var showPrompt = false

    private var ratio: CGFloat {
        if let w = image.width, let h = image.height, h > 0 { return CGFloat(w) / CGFloat(h) }
        switch image.spec.aspect {
        case "portrait": return 7 / 9
        case "landscape": return 9 / 7
        case "wide": return 16 / 9
        case "ultrawide": return 11 / 4
        default: return 1
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ZStack {
                RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Look.card)
                if image.status == "done", let url = image.url {
                    RemoteImage(path: url, contentMode: .fit) { ProgressView() }
                        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
                        .onTapGesture { fullScreen = true }
                        .accessibilityAddTraits(.isButton)
                        .accessibilityLabel("Generated image. \(image.spec.prompt)")
                } else if image.status == "error" {
                    VStack(spacing: 10) {
                        Text(image.error ?? "The image couldn't be generated.").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                        Button("Try again") { chat.retryImage(messageId: messageId, imageId: image.id) }
                            .buttonStyle(.bordered)
                            .disabled(chat.liveActive)
                    }
                    .padding()
                } else {
                    VStack(spacing: 10) {
                        Text(phase).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                        if let p = image.progress, p.total > 0 {
                            ProgressView(value: Double(p.step), total: Double(p.total)).frame(maxWidth: 240)
                        } else {
                            ProgressView().frame(maxWidth: 240)
                        }
                        if live {
                            Button("Cancel") { chat.stop() }.font(.footnote)
                        }
                    }
                    .padding()
                }
            }
            .aspectRatio(ratio, contentMode: .fit)
            .frame(maxWidth: 560)

            HStack(spacing: 14) {
                Text(caption).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength: 0)
                Button(showPrompt ? "Hide prompt" : "Prompt") { withAnimation(.snappy) { showPrompt.toggle() } }.font(.caption)
            }
            .frame(maxWidth: 560)
            if showPrompt {
                Text(image.spec.prompt).font(.footnote).foregroundStyle(.secondary).textSelection(.enabled).frame(maxWidth: 560, alignment: .leading)
            }
        }
        .fullScreenCover(isPresented: $fullScreen) {
            if let url = image.url { ImageViewer(path: url, prompt: image.spec.prompt) }
        }
    }

    private var phase: String {
        guard let p = image.progress else { return "Queued" }
        return p.phase == "Rendering" && p.total > 0 ? "Rendering, step \(p.step) of \(p.total)" : p.phase
    }

    private var caption: String {
        var parts = ["Z-Image " + (image.spec.quality == "photo" ? "base" : "turbo")]
        if let w = image.width, let h = image.height { parts.append("\(w)x\(h)") }
        if let s = image.seconds { parts.append("\(s) s") }
        return parts.joined(separator: ", ")
    }
}

/// Full-screen zoomable image with save and share.
struct ImageViewer: View {
    let path: String
    let prompt: String
    @Environment(\.dismiss) private var dismiss
    @Environment(\.api) private var api
    @State private var image: UIImage?
    @State private var scale: CGFloat = 1
    @State private var lastScale: CGFloat = 1
    @State private var saved = false
    @State private var saveError: String?

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .scaleEffect(scale)
                        .gesture(MagnifyGesture()
                            .onChanged { scale = max(1, min(6, lastScale * $0.magnification)) }
                            .onEnded { _ in lastScale = scale })
                        .onTapGesture(count: 2) {
                            withAnimation(.snappy) { scale = scale > 1 ? 1 : 2.5 }
                            lastScale = scale
                        }
                } else {
                    ProgressView().tint(.white)
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                        .accessibilityLabel("Close")
                }
                ToolbarItemGroup(placement: .bottomBar) {
                    if let image {
                        ShareLink(item: Image(uiImage: image), preview: SharePreview(prompt, image: Image(uiImage: image))) {
                            Label("Share", systemImage: "square.and.arrow.up")
                        }
                        Spacer()
                        Button {
                            save(image)
                        } label: {
                            Label(saved ? "Saved" : "Save to Photos", systemImage: saved ? "checkmark" : "square.and.arrow.down")
                        }
                        .disabled(saved)
                    }
                }
            }
            .alert("Couldn't save", isPresented: Binding(get: { saveError != nil }, set: { if !$0 { saveError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(saveError ?? "") }
        }
        .task {
            if let api { image = await ImageCache.shared.image(path, api: api) }
        }
    }

    private func save(_ image: UIImage) {
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                Task { @MainActor in saveError = "Allow Redstone to add photos in Settings." }
                return
            }
            PHPhotoLibrary.shared().performChanges {
                PHAssetChangeRequest.creationRequestForAsset(from: image)
            } completionHandler: { ok, error in
                Task { @MainActor in
                    if ok { saved = true } else { saveError = error?.localizedDescription ?? "Unknown error." }
                }
            }
        }
    }
}
