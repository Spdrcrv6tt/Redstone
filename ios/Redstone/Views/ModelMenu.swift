import SwiftUI

/// The navigation-bar title: current model, with model and reasoning choices in its menu.
struct ModelMenu: View {
    @Bindable var chat: ChatStore
    @Environment(SettingsStore.self) private var settings

    var body: some View {
        Menu {
            Section("Model") {
                ForEach(chat.models) { m in
                    Button {
                        chat.setModel(m.name)
                    } label: {
                        if m.name == chat.currentModelName {
                            Label(m.name, systemImage: "checkmark")
                        } else {
                            Text(m.name)
                        }
                        Text(m.details + (chat.loadedModels.contains(m.name) ? ", loaded" : ""))
                    }
                }
            }
            if let model = chat.currentModel, !model.thinkLevels.isEmpty {
                let current = settings.think(for: model)
                Section("Reasoning") {
                    ForEach(model.thinkLevels, id: \.self) { level in
                        Button {
                            settings.setThink(level, for: model.name)
                        } label: {
                            if level == current {
                                Label(level.label, systemImage: "checkmark")
                            } else {
                                Text(level.label + (level == model.thinkDefault ? " (default)" : ""))
                            }
                        }
                    }
                }
            }
            Button {
                Task { await chat.refresh() }
            } label: {
                Label("Refresh models", systemImage: "arrow.clockwise")
            }
        } label: {
            HStack(spacing: 4) {
                VStack(spacing: 0) {
                    Text(chat.currentModelName).font(.subheadline.weight(.semibold)).lineLimit(1)
                    if let model = chat.currentModel, let level = settings.think(for: model) {
                        Text("Reasoning: \(level.label)").font(.caption2).foregroundStyle(.secondary)
                    }
                }
                Image(systemName: "chevron.down").font(.caption2.weight(.bold)).foregroundStyle(.secondary)
            }
            .foregroundStyle(.primary)
        }
        .accessibilityLabel("Model: \(chat.currentModelName)")
    }
}
