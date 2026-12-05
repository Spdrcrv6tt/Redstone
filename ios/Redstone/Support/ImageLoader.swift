import SwiftUI
import UIKit

/// Loads images the server serves behind sign-in (generated images, attachments, proxied photos).
actor ImageCache {
    static let shared = ImageCache()
    private let memory = NSCache<NSString, UIImage>()
    private var inflight: [String: Task<UIImage?, Never>] = [:]

    init() { memory.totalCostLimit = 120_000_000 }

    func image(_ path: String, api: RedstoneAPI) async -> UIImage? {
        if let hit = memory.object(forKey: path as NSString) { return hit }
        if let task = inflight[path] { return await task.value }
        let task = Task<UIImage?, Never> {
            guard let data = try? await api.data(for: path), let img = UIImage(data: data) else { return nil }
            return img
        }
        inflight[path] = task
        let img = await task.value
        inflight[path] = nil
        if let img { memory.setObject(img, forKey: path as NSString, cost: Int(img.size.width * img.size.height * img.scale * img.scale * 4)) }
        return img
    }
}

struct RemoteImage<Placeholder: View>: View {
    let path: String
    var contentMode: ContentMode = .fit
    @ViewBuilder var placeholder: () -> Placeholder
    @Environment(\.api) private var api
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().aspectRatio(contentMode: contentMode)
            } else {
                placeholder()
            }
        }
        .task(id: path) {
            guard let api else { return }
            image = await ImageCache.shared.image(path, api: api)
        }
    }
}

private struct APIKey: EnvironmentKey {
    static let defaultValue: RedstoneAPI? = nil
}

extension EnvironmentValues {
    var api: RedstoneAPI? {
        get { self[APIKey.self] }
        set { self[APIKey.self] = newValue }
    }
}
