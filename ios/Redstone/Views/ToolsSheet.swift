import SwiftUI

/// The "+" sheet: big tiles for photos, camera and files, then tools, each with what it does.
struct ToolsSheet: View {
    @Bindable var composer: ComposerModel
    @Environment(SettingsStore.self) private var settings
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(spacing: 12) {
                    tile("Photos", "photo.on.rectangle") { composer.showPhotos = true }
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        tile("Camera", "camera") { composer.showCamera = true }
                    }
                    tile("Files", "folder") { composer.showFiles = true }
                }

                VStack(spacing: 4) {
                    tool("Images", "Create with Z-Image on your PC", "photo.badge.plus", selected: composer.mode == .image) {
                        composer.mode = composer.mode == .image ? .chat : .image
                    }
                    tool("Web search", "Search the web before answering", "globe", selected: composer.mode == .search) {
                        composer.mode = composer.mode == .search ? .chat : .search
                    }
                    tool("Code and documents", "Attach files or a whole project", "chevron.left.forwardslash.chevron.right", selected: false) {
                        composer.showFiles = true
                    }
                }

                VStack(alignment: .leading, spacing: 10) {
                    Text("Every message").font(.footnote.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal, 6)
                    Picker("Web search", selection: Binding(get: { settings.searchMode }, set: { settings.shared.searchMode = $0 })) {
                        Text("Auto").tag("auto")
                        Text("Always").tag("always")
                        Text("Off").tag("off")
                    }
                    .pickerStyle(.segmented)
                    Toggle("Let the model create images", isOn: Binding(get: { settings.imageTool }, set: { settings.shared.imageTool = $0 }))
                        .padding(.horizontal, 6)
                }
            }
            .padding(20)
        }
        .tint(Look.ember)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func tile(_ title: String, _ icon: String, action: @escaping () -> Void) -> some View {
        Button {
            dismiss()
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(350))
                action()
            }
        } label: {
            VStack(spacing: 8) {
                Image(systemName: icon).font(.system(size: 22))
                Text(title).font(.subheadline.weight(.medium))
            }
            .frame(maxWidth: .infinity)
            .frame(height: 96)
            .contentShape(RoundedRectangle(cornerRadius: 24))
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .accessibilityLabel(title)
    }

    private func tool(_ title: String, _ subtitle: String, _ icon: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            withAnimation(.smooth) { action() }
            dismiss()
        } label: {
            HStack(spacing: 16) {
                Image(systemName: icon).font(.system(size: 20)).frame(width: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.body.weight(.medium))
                    Text(subtitle).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                if selected { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Look.ember) }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(selected ? Look.bubble : .clear, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
