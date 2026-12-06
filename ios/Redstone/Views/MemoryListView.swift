import SwiftUI

/// Settings > Saved memories: every memory the model keeps across chats. Tap one to edit it, swipe to delete,
/// add one by hand, or delete them all. Shared with Redstone on the web.
struct MemoryListView: View {
    let api: RedstoneAPI
    @State private var items: [MemoryEntry]?
    @State private var error: String?
    @State private var draft = ""
    @State private var editing: MemoryEntry?
    @State private var editText = ""
    @State private var confirmClear = false

    var body: some View {
        List {
            if let items {
                if items.isEmpty {
                    Section {
                        Text("Nothing saved yet. When you tell Redstone something worth keeping, it shows up here.")
                            .foregroundStyle(.secondary)
                    }
                } else {
                    Section {
                        ForEach(items) { m in
                            Button {
                                editText = m.text
                                editing = m
                            } label: {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(m.text).foregroundStyle(.primary)
                                    Text("\(m.source == "user" ? "Added by you" : "Saved by the model"), \(Self.date(m.createdAt))")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                // The whole row stays tappable; plain style keeps the text from taking the app's red tint.
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .swipeActions {
                                Button("Delete", role: .destructive) { run { try await api.deleteMemory(m.id) } }
                            }
                        }
                    } footer: {
                        Text("Changes here reach open chats on their next message.")
                    }
                }
            } else {
                Section { ProgressView() }
            }

            Section("Add a memory") {
                TextField("For example: I'm vegetarian.", text: $draft, axis: .vertical)
                    .submitLabel(.done)
                    .onSubmit(add)
                Button("Add", action: add)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }

            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }

            if let items, !items.isEmpty {
                Section {
                    Button("Delete All Memories", role: .destructive) { confirmClear = true }
                }
            }
        }
        .navigationTitle("Saved Memories")
        .navigationBarTitleDisplayMode(.inline)
        .task { run { try await api.memories() } }
        .refreshable { await load() }
        .alert("Edit memory", isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) {
            TextField("Memory", text: $editText)
            Button("Save") {
                if let m = editing {
                    let text = editText
                    run { try await api.editMemory(m.id, text: text) }
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete every memory?", isPresented: $confirmClear, titleVisibility: .visible) {
            Button("Delete All", role: .destructive) { run { try await api.clearMemories() } }
        } message: {
            Text("New chats start without them, on the web too.")
        }
    }

    private func add() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        run { try await api.addMemory(text) }
    }

    private func load() async {
        do {
            items = try await api.memories()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func run(_ op: @escaping () async throws -> [MemoryEntry]) {
        Task { @MainActor in
            do {
                items = try await op()
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    static func date(_ ms: Double) -> String {
        Date(timeIntervalSince1970: ms / 1000).formatted(date: .abbreviated, time: .omitted)
    }
}

/// remember, update_memory, forget in a reply: one line saying what changed in memory.
struct MemoryChangeView: View {
    let tool: ToolEvent

    private var verb: String {
        if tool.status == "running" {
            switch tool.name {
            case "update_memory": return "Updating memory"
            case "forget": return "Forgetting"
            default: return "Saving to memory"
            }
        }
        if tool.status == "error" { return "Couldn't update memory" }
        switch tool.memory?.action {
        case "duplicate": return "Already in memory"
        case "updated": return "Updated memory"
        case "forgot": return "Forgot"
        default: return "Saved to memory"
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if tool.status == "running" {
                ProgressView().controlSize(.mini)
            } else if tool.status == "error" {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(.red)
            } else {
                Image(systemName: "person.text.rectangle")
            }
            if tool.status == "error" {
                Text(verb + (tool.error.map { ": " + $0 } ?? ""))
            } else {
                let quoted = Text("“\(tool.memory?.text ?? tool.label)”").foregroundStyle(.tertiary)
                Text("\(verb) \(quoted)")
            }
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .lineLimit(3)
        .accessibilityElement(children: .combine)
    }
}
