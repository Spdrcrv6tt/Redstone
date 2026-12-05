import SwiftUI

/// Contents of the model dropdown under the model name: models, then how hard the current one thinks.
struct ModelMenuItems: View {
    @Bindable var chat: ChatStore
    @Environment(SettingsStore.self) private var settings

    var body: some View {
        Section {
            ForEach(chat.models) { m in
                Button {
                    chat.setModel(m.name)
                } label: {
                    if m.name == chat.currentModelName {
                        Label(ModelNames.short(m), systemImage: "checkmark")
                    } else {
                        Text(ModelNames.short(m))
                    }
                    Text(m.details + (chat.loadedModels.contains(m.name) ? ", ready" : ""))
                }
            }
        }
        if let model = chat.currentModel, !model.thinkLevels.isEmpty {
            Picker(selection: Binding(
                get: { settings.think(for: model)?.storageKey ?? "" },
                set: { key in
                    if let level = model.thinkLevels.first(where: { $0.storageKey == key }) { settings.setThink(level, for: model.name) }
                })) {
                ForEach(model.thinkLevels, id: \.self) { level in
                    Text(level.label + (level == model.thinkDefault ? " (default)" : "")).tag(level.storageKey)
                }
            } label: {
                Label("Reasoning: \(settings.think(for: model)?.label ?? "Default")", systemImage: "brain")
            }
            .pickerStyle(.menu)
        }
        Button {
            Task { await chat.refresh() }
        } label: {
            Label("Refresh models", systemImage: "arrow.clockwise")
        }
    }
}
