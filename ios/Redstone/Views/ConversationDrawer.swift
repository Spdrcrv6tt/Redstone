import SwiftUI

/// Chats: search, Redstone Code sessions, pinned and recent conversations, new chat and settings in the glass top bar.
/// On iPhone it slides in from the left over the conversation; on iPad it is the sidebar.
/// The container provides the navigation bar (a NavigationStack in the drawer, the split view's column on iPad).
struct ConversationDrawer: View {
    @Bindable var chat: ChatStore
    /// Chats or Redstone Code: the drawer switches the main area between them.
    @Binding var section: AppSection
    /// Redstone Code, when this server has it: its sessions are listed above the chats, like chats.
    var code: CodeStore?
    var openSettings: () -> Void
    var close: () -> Void
    @Environment(SettingsStore.self) private var settings
    @State private var query = ""
    @State private var renaming: ConversationMeta?
    @State private var renameText = ""
    @State private var deleting: ConversationMeta?
    @State private var showAllCode = false
    @State private var renamingCode: CodeMeta?
    @State private var deletingCode: CodeMeta?
    /// Code sessions shown before "Show all".
    private static let codeShown = 5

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
            if let code {
                codeSection(code)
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
        .refreshable {
            await chat.refresh()
            await code?.refresh()
        }
        .task { await code?.refresh() }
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
        .alert("Rename session", isPresented: Binding(get: { renamingCode != nil }, set: { if !$0 { renamingCode = nil } })) {
            TextField("Title", text: $renameText)
            Button("Cancel", role: .cancel) { renamingCode = nil }
            Button("Save") {
                if let r = renamingCode { code?.rename(r.id, to: renameText) }
                renamingCode = nil
            }
        }
        .confirmationDialog("Delete this session?", isPresented: Binding(get: { deletingCode != nil }, set: { if !$0 { deletingCode = nil } }), titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                if let d = deletingCode { withAnimation { code?.delete(d.id) } }
                deletingCode = nil
            }
        } message: {
            Text("“\(deletingCode?.title ?? "")” and its history are removed from the PC. Files it changed stay as they are.")
        }
    }

    /// Redstone Code: a new session (an empty window, like a new chat) and the sessions on the PC, newest first.
    @ViewBuilder private func codeSection(_ code: CodeStore) -> some View {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let all = q.isEmpty ? code.sessions : code.sessions.filter { $0.title.lowercased().contains(q) }
        let shown = showAllCode || !q.isEmpty ? all : Array(all.prefix(Self.codeShown))
        if q.isEmpty || !all.isEmpty {
            Section {
                if q.isEmpty { newCodeRow(code) }
                ForEach(shown) { codeRow($0, code) }
                if q.isEmpty && all.count > Self.codeShown {
                    Button {
                        withAnimation(.smooth) { showAllCode.toggle() }
                    } label: {
                        Text(showAllCode ? "Show fewer" : "Show all \(all.count)")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.vertical, 2)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                }
            } header: {
                Text("Code")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .textCase(nil)
            }
        }
    }

    private func newCodeRow(_ code: CodeStore) -> some View {
        let selected = section == .code && code.openId == nil
        return Button {
            code.newSession()
            section = .code
            close()
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "terminal")
                    .font(.body.weight(.medium))
                    .frame(width: 22)
                Text("New Code session")
                    .font(.body.weight(selected ? .semibold : .medium))
                Spacer(minLength: 0)
                if code.needsSignIn {
                    Image(systemName: "lock")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .accessibilityLabel("Sign-in needed")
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
        .accessibilityLabel("New Code session")
        .accessibilityHint("Opens an empty Redstone Code window that runs on your PC")
    }

    private func codeRow(_ s: CodeMeta, _ code: CodeStore) -> some View {
        let selected = section == .code && s.id == code.openId
        return Button {
            code.open(s.id)
            section = .code
            close()
        } label: {
            HStack(spacing: 10) {
                Text(s.title)
                    .lineLimit(1)
                    .font(.body.weight(selected ? .semibold : .regular))
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
                if s.running {
                    ThinkingMark(size: 16).accessibilityLabel("Working")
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
            Button(role: .destructive) { deletingCode = s } label: { Label("Delete", systemImage: "trash") }
        }
        .contextMenu {
            Button {
                renameText = s.title
                renamingCode = s
            } label: { Label("Rename", systemImage: "pencil") }
            Button(role: .destructive) { deletingCode = s } label: { Label("Delete", systemImage: "trash") }
        }
        .accessibilityLabel(s.title)
        .accessibilityValue(s.running ? "Working" : "")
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
