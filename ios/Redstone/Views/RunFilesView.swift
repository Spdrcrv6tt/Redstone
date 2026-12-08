import SwiftUI

/// Drawings, charts and other files run_python saved, under the reply: pictures large on white (tap for full
/// screen, with save and share), anything else as a row that downloads it and opens the share sheet (Save to
/// Files, AirDrop, Mail).
struct RunFilesView: View {
    let files: [RunFile]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(files.filter(\.isPicture)) { RunPicture(file: $0) }
            ForEach(files.filter { !$0.isPicture }) { RunDownload(file: $0) }
        }
    }
}

private struct RunPicture: View {
    let file: RunFile
    @State private var fullScreen = false

    private var ratio: CGFloat {
        if let w = file.width, let h = file.height, w > 0, h > 0 { return CGFloat(w) / CGFloat(h) }
        return 1
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // Drawings are made on white; they stay on white in dark mode too.
            ZStack {
                Color.white
                RemoteImage(path: file.path, contentMode: .fit) { ProgressView() }
            }
            .aspectRatio(ratio, contentMode: .fit)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.primary.opacity(0.1)))
            .frame(maxWidth: 560)
            .onTapGesture { fullScreen = true }
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel("Drawing, \(file.name)")
            Text(file.previewOf.map { "\(file.name), preview of \($0)" } ?? file.name)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .fullScreenCover(isPresented: $fullScreen) { ImageViewer(path: file.path, prompt: file.name) }
    }
}

private struct SharedFile: Identifiable {
    let id = UUID()
    let url: URL
}

private struct RunDownload: View {
    let file: RunFile
    @Environment(\.api) private var api
    @State private var shared: SharedFile?
    @State private var busy = false
    @State private var failed = false

    var body: some View {
        Button {
            Task { await fetch() }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "doc").foregroundStyle(.secondary)
                Text(file.name).lineLimit(1).truncationMode(.middle)
                Text(ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file))
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                Spacer(minLength: 0)
                if busy {
                    ProgressView()
                } else {
                    Image(systemName: failed ? "exclamationmark.triangle" : "square.and.arrow.down").foregroundStyle(.secondary)
                }
            }
            .font(.subheadline)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Look.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .frame(maxWidth: 560, alignment: .leading)
        .disabled(busy)
        .accessibilityLabel(failed ? "Couldn't download \(file.name). Try again" : "Download \(file.name)")
        .sheet(item: $shared) { ShareSheet(items: [$0.url]) }
    }

    /// Downloads into a folder of its own under tmp, named as the script named it, so Files and Mail keep the name.
    private func fetch() async {
        guard let api else { return }
        busy = true
        defer { busy = false }
        do {
            let data = try await api.data(for: file.downloadPath)
            let folder = FileManager.default.temporaryDirectory.appending(path: "run-files/\(file.id)", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let name = file.name.replacingOccurrences(of: "/", with: "_")
            let url = folder.appending(path: name.isEmpty ? "file" : name)
            try data.write(to: url, options: .atomic)
            failed = false
            shared = SharedFile(url: url)
        } catch {
            failed = true
        }
    }
}
