import SwiftUI

/// Chats: search, pinned and recent conversations, new chat and settings in the glass top bar.
/// On iPhone it slides in from the left over the conversation; on iPad it is the sidebar.
/// The container provides the navigation bar (a NavigationStack in the drawer, the split view's column on iPad).
struct ConversationDrawer: View {
    @Bindable var chat: ChatStore
    /// Chats or Redstone Code: the drawer switches the main area between them.
    @Binding var section: AppSection
    /// A Code session is working on the PC.
    var codeRunning = false
    var openSettings: () -> Void
    var close: () -> Void
    @Environment(SettingsStore.self) private var settings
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

    private var initial: String {
        let name = settings.shared.displayName?.trimmingCharacters(in: .whitespaces) ?? ""
        return name.first.map { String($0).uppercased() } ?? ""
    }

    var body: some View {
        List {
            if query.isEmpty {
                Section { codeRow }
            }
            ForEach(groups, id: \.0) { group in
                Section {
                    ForEach(group.1) { row($0) }
                } header: {
                    Text(group.0)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .textCase(nil)
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Look.canvas)
        .contentMargins(.horizontal, 6, for: .scrollContent)
        .overlay {
            if chat.conversations.isEmpty {
                ContentUnavailableView("No chats yet", systemImage: "bubble.left.and.text.bubble.right",
                                       description: Text("Your chats show up here, on every device you use Redstone on."))
            } else if groups.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
        .navigationTitle("Chats")
        .navigationBarTitleDisplayMode(.large)
        .searchable(text: $query, prompt: "Search chats")
        .refreshable { await chat.refresh() }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button(action: openSettings) {
                    if initial.isEmpty {
                        Image(systemName: "gearshape")
                    } else {
                        Text(initial)
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 24, height: 24)
                    }
                }
                .accessibilityLabel("Settings")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    chat.newChat()
                    section = .chats
                    close()
                } label: { Image(systemName: "square.and.pencil") }
                    .accessibilityLabel("New chat")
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
                if let d = deleting { withAnimation { chat.delete(d.id) } }
                deleting = nil
            }
        } message: {
            Text("“\(deleting?.title ?? "")” is deleted from Redstone on every device.")
        }
    }

    /// Redstone Code: sessions running on the PC.
    private var codeRow: some View {
        let selected = section == .code
        return Button {
            section = .code
            close()
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "terminal")
                    .font(.body.weight(.medium))
                    .frame(width: 22)
                Text("Code")
                    .font(.body.weight(selected ? .semibold : .medium))
                Spacer(minLength: 0)
                if codeRunning {
                    ThinkingMark(size: 16).accessibilityLabel("A session is working")
                }
            }
            .foregroundStyle(.primary)
            .padding(.vertical, 3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowSeparator(.hidden)
        .listRowBackground(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(selected ? Look.bubble : .clear)
                .padding(.horizontal, 8)
                .padding(.vertical, 1))
        .accessibilityLabel("Code")
        .accessibilityHint("Redstone Code sessions on your PC")
    }

    private func row(_ c: ConversationMeta) -> some View {
        let selected = section == .chats && c.id == chat.selectedId
        let pinned = c.pinned ?? false
        return Button {
            Task { await chat.open(c.id) }
            section = .chats
            close()
        } label: {
            HStack(spacing: 10) {
                Text(c.title)
                    .lineLimit(1)
                    .font(.body.weight(selected ? .semibold : .regular))
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
                if c.activeTurn != nil || chat.live?.conversationId == c.id {
                    ThinkingMark(size: 16).accessibilityLabel("Writing a reply")
                }
            }
            .padding(.vertical, 3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowSeparator(.hidden)
        .listRowBackground(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(selected ? Look.bubble : .clear)
                .padding(.horizontal, 8)
                .padding(.vertical, 1))
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { deleting = c } label: { Label("Delete", systemImage: "trash") }
        }
        .swipeActions(edge: .leading) {
            Button { withAnimation { chat.togglePin(c.id) } } label: {
                Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash.fill" : "pin.fill")
            }
            .tint(.orange)
        }
        .contextMenu {
            Button { withAnimation { chat.togglePin(c.id) } } label: {
                Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin")
            }
            Button {
                renameText = c.title
                renaming = c
            } label: { Label("Rename", systemImage: "pencil") }
            Button(role: .destructive) { deleting = c } label: { Label("Delete", systemImage: "trash") }
        }
        .accessibilityLabel(c.title)
    }
}
