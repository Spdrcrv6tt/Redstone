import SwiftUI

/// Chats: search, new chat, pinned and recent conversations, settings. A drawer on iPhone, a sidebar on iPad.
struct ConversationDrawer: View {
    @Bindable var chat: ChatStore
    @Binding var showSettings: Bool
    var showsClose = true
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

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Redstone").font(.title2.weight(.semibold))
                Spacer()
                if showsClose {
                    GlassIconButton(systemImage: "xmark", label: "Close chats", action: close)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 62)
            .padding(.bottom, 10)

            VStack(spacing: 4) {
                Button {
                    chat.newChat()
                    close()
                } label: {
                    Label("New chat", systemImage: "square.and.pencil")
                        .font(.body.weight(.medium))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16)
                        .frame(height: 48)
                        .background(Look.bubble, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                HStack(spacing: 12) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary).frame(width: 22)
                    TextField("Search", text: $query)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                .padding(.horizontal, 16)
                .frame(height: 48)
            }
            .padding(.horizontal, 12)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if chat.conversations.isEmpty {
                        Text("Your chats will show up here.").foregroundStyle(.secondary).padding(16)
                    } else if groups.isEmpty {
                        Text("No chats match “\(query)”.").foregroundStyle(.secondary).padding(16)
                    }
                    ForEach(groups, id: \.0) { group in
                        Text(group.0)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 16)
                            .padding(.top, 18)
                            .padding(.bottom, 4)
                        ForEach(group.1) { c in row(c) }
                    }
                }
                .padding(.horizontal, 8)
                .padding(.bottom, 100)
            }
            .scrollEdgeEffectStyle(.soft, for: .all)
            .refreshable { await chat.refresh() }
        }
        .overlay(alignment: .bottom) {
            HStack(spacing: 12) {
                Button { showSettings = true } label: {
                    HStack(spacing: 10) {
                        RedstoneMark().frame(width: 22, height: 22)
                        Text(settings.shared.displayName?.isEmpty == false ? settings.shared.displayName! : "Redstone")
                            .font(.subheadline.weight(.medium))
                        Spacer(minLength: 0)
                        Image(systemName: "gearshape").foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 16)
                    .frame(height: 50)
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: Capsule())
                .accessibilityLabel("Settings")
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 28)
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
        let selected = c.id == chat.selectedId
        return Button {
            Task { await chat.open(c.id) }
            close()
        } label: {
            HStack(spacing: 8) {
                if c.pinned ?? false { Image(systemName: "pin.fill").font(.caption).foregroundStyle(.secondary) }
                Text(c.title).lineLimit(1).font(.body.weight(selected ? .semibold : .regular))
                Spacer(minLength: 0)
                if c.activeTurn != nil || chat.live?.conversationId == c.id {
                    ThinkingMark(size: 14).accessibilityLabel("Writing a reply")
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(selected ? Look.bubble : .clear, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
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
        .accessibilityLabel(c.title)
    }
}
