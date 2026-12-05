import SwiftUI

struct ConversationList: View {
    @Bindable var chat: ChatStore
    @Binding var showSettings: Bool
    var onPick: () -> Void
    @State private var query = ""
    @State private var renaming: ConversationMeta?
    @State private var renameText = ""
    @State private var deleting: ConversationMeta?

    private var groups: [(String, [ConversationMeta])] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let list = q.isEmpty ? chat.conversations : chat.conversations.filter { $0.title.lowercased().contains(q) }
        var out: [(String, [ConversationMeta])] = []
        for c in list {
            let label = (c.pinned ?? false) ? "Pinned" : Self.group(c.updated)
            if out.last?.0 == label { out[out.count - 1].1.append(c) } else { out.append((label, [c])) }
        }
        return out
    }

    static func group(_ date: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(date) { return "Today" }
        if cal.isDateInYesterday(date) { return "Yesterday" }
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: date), to: cal.startOfDay(for: .now)).day ?? 0
        if days < 7 { return "Previous 7 days" }
        if days < 30 { return "Previous 30 days" }
        return date.formatted(.dateTime.month(.wide).year())
    }

    var body: some View {
        List(selection: Binding(get: { chat.selectedId }, set: { id in
            guard let id else { return }
            Task { await chat.open(id) }
            onPick()
        })) {
            if chat.conversations.isEmpty {
                Text("Your chats will show up here.").foregroundStyle(.secondary).listRowBackground(Color.clear)
            } else if groups.isEmpty {
                Text("No chats match “\(query)”.").foregroundStyle(.secondary)
            }
            ForEach(groups, id: \.0) { group in
                Section(group.0) {
                    ForEach(group.1) { c in
                        row(c).tag(c.id)
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .searchable(text: $query, prompt: "Search chats")
        .refreshable { await chat.refresh() }
        .navigationTitle("Chats")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button { showSettings = true } label: { Image(systemName: "gearshape") }
                    .accessibilityLabel("Settings")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    chat.newChat()
                    onPick()
                } label: { Image(systemName: "square.and.pencil") }
                    .accessibilityLabel("New chat")
                    .keyboardShortcut("n", modifiers: .command)
            }
        }
        .alert("Rename chat", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Title", text: $renameText)
            Button("Cancel", role: .cancel) { renaming = nil }
            Button("Save") {
                if let r = renaming { chat.rename(r.id, to: renameText) }
                renaming = nil
            }
        }
        .confirmationDialog("Delete this chat?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                if let d = deleting { chat.delete(d.id) }
                deleting = nil
            }
        } message: {
            Text("“\(deleting?.title ?? "")” is deleted from Redstone on every device.")
        }
    }

    private func row(_ c: ConversationMeta) -> some View {
        HStack(spacing: 8) {
            Text(c.title).lineLimit(1)
            Spacer(minLength: 0)
            if c.activeTurn != nil || chat.live?.conversationId == c.id {
                ProgressView().controlSize(.small).accessibilityLabel("Writing a reply")
            }
        }
        .contextMenu {
            Button { chat.togglePin(c.id) } label: {
                Label((c.pinned ?? false) ? "Unpin" : "Pin", systemImage: (c.pinned ?? false) ? "pin.slash" : "pin")
            }
            Button {
                renameText = c.title
                renaming = c
            } label: { Label("Rename", systemImage: "pencil") }
            Button(role: .destructive) { deleting = c } label: { Label("Delete", systemImage: "trash") }
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { deleting = c } label: { Label("Delete", systemImage: "trash") }
        }
        .swipeActions(edge: .leading) {
            Button { chat.togglePin(c.id) } label: { Label("Pin", systemImage: "pin") }.tint(.orange)
        }
    }
}
