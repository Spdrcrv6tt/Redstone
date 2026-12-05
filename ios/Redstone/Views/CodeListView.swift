import SwiftUI

/// The Code section: Redstone Code sessions on the PC, and the open one pushed on top.
struct CodeRoot: View {
    @Bindable var code: CodeStore
    let showsMenuButton: Bool
    var openDrawer: () -> Void

    var body: some View {
        NavigationStack(path: $code.path) {
            CodeSessionList(code: code, showsMenuButton: showsMenuButton, openDrawer: openDrawer)
                .navigationDestination(for: String.self) { _ in
                    CodeSessionView(code: code)
                }
        }
        // Controls stay neutral; the ember accent is kept for send and sign-in.
        .tint(Color.primary)
        .sheet(isPresented: $code.showSignIn) {
            AccessSignInSheet(url: code.signInURL) { code.accessSignedIn($0) }
        }
    }
}

/// Sessions, newest first: title, folder, a working mark while it runs, and when it last changed.
struct CodeSessionList: View {
    @Bindable var code: CodeStore
    let showsMenuButton: Bool
    var openDrawer: () -> Void
    @State private var showNew = false

    var body: some View {
        List {
            if let error = code.listError, !code.needsSignIn {
                Label(error, systemImage: "exclamationmark.triangle")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            ForEach(code.sessions) { row($0) }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Look.canvas)
        .contentMargins(.horizontal, 6, for: .scrollContent)
        .overlay { emptyState }
        .navigationTitle("Code")
        .navigationBarTitleDisplayMode(.large)
        .refreshable { await code.refresh() }
        .task { await code.refresh() }
        .toolbar {
            if showsMenuButton {
                ToolbarItem(placement: .topBarLeading) {
                    Button(action: openDrawer) { Image(systemName: "line.3.horizontal") }
                        .accessibilityLabel("Chats")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { showNew = true } label: { Image(systemName: "plus") }
                    .accessibilityLabel("New session")
                    .disabled(code.needsSignIn)
            }
        }
        .sheet(isPresented: $showNew) {
            NewCodeSessionSheet(code: code)
        }
    }

    @ViewBuilder private var emptyState: some View {
        if code.needsSignIn {
            ContentUnavailableView {
                Label("Sign in with Cloudflare", systemImage: "lock.shield")
            } description: {
                Text("Redstone Code works on your PC with full access, so it asks for a second sign-in.")
            } actions: {
                Button("Sign in with Cloudflare") { code.requestSignIn() }
                    .buttonStyle(.glassProminent)
                    .tint(Look.ember)
            }
        } else if code.sessions.isEmpty {
            if code.loadingList {
                ThinkingMark(size: 32)
            } else if code.listError == nil {
                ContentUnavailableView("No sessions yet", systemImage: "terminal",
                                       description: Text("Start one with the + button. It keeps working on the PC after you close the app."))
            }
        }
    }

    private func row(_ s: CodeMeta) -> some View {
        Button {
            code.open(s.id)
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(s.title)
                        .font(.body.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(code.displayPath(s.cwd))
                        .font(.footnote.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.head)
                }
                Spacer(minLength: 8)
                if s.running {
                    ThinkingMark(size: 16)
                } else {
                    Text(s.updated, format: .relative(presentation: .named, unitsStyle: .abbreviated))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowSeparator(.hidden)
        .listRowBackground(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(s.id == code.openId ? Look.bubble : .clear)
                .padding(.horizontal, 8)
                .padding(.vertical, 1))
        .accessibilityLabel(s.title)
        .accessibilityValue(s.running ? "Working" : "")
    }
}

/// A new session: what to do, and the folder on the PC to start in (the PC user's home unless changed).
struct NewCodeSessionSheet: View {
    let code: CodeStore
    @Environment(\.dismiss) private var dismiss
    @State private var folder = ""
    @State private var message = ""
    @State private var busy = false
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("What should it do?", text: $message, axis: .vertical)
                        .lineLimit(3...10)
                        .focused($focused)
                        .accessibilityLabel("First message")
                } header: {
                    Text("First message")
                }
                Section {
                    TextField(code.host?.home ?? "Folder on the PC", text: $folder)
                        .font(.body.monospaced())
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("Folder")
                } header: {
                    Text("Folder")
                } footer: {
                    Text("Where it starts. It can move to other folders as it works.")
                }
                if let error = code.listError {
                    Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary) }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Look.canvas)
            .navigationTitle("New session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                        .accessibilityLabel("Cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: start) {
                        if busy { ProgressView() } else { Image(systemName: "arrow.up") }
                    }
                    .buttonStyle(.glassProminent)
                    .tint(Look.ember)
                    .disabled(busy || message.trimmed.isEmpty)
                    .accessibilityLabel("Start session")
                }
            }
            .onAppear {
                if folder.isEmpty { folder = code.host?.home ?? "" }
                focused = true
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func start() {
        busy = true
        code.listError = nil
        Task {
            if let id = await code.create(cwd: folder, text: message) {
                dismiss()
                code.open(id)
            }
            busy = false
        }
    }
}
