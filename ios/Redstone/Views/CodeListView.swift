import SwiftUI

/// Redstone Code, laid out like the chats: picking Code opens an empty session window with the composer, an
/// open session fills the screen, and the sessions are listed in the drawer above the chats.
struct CodeRoot: View {
    @Bindable var code: CodeStore
    let showsMenuButton: Bool
    var openDrawer: () -> Void
    var section: Binding<AppSection>?

    var body: some View {
        NavigationStack {
            CodeSessionView(code: code, showsMenuButton: showsMenuButton, openDrawer: openDrawer, section: section)
        }
        // Controls stay neutral; the ember accent is kept for send and sign-in.
        .tint(Color.primary)
        .sheet(isPresented: $code.showSignIn) {
            AccessSignInSheet(url: code.signInURL) { code.accessSignedIn($0) }
        }
        .task { await code.refresh() }
    }
}

/// A new session: the mark and a greeting, as on a new chat, with where it will start on the PC.
struct CodeHomeView: View {
    let code: CodeStore
    @Environment(SettingsStore.self) private var settings
    @State private var appeared = false

    private var firstName: String? {
        guard let n = settings.shared.displayName?.trimmingCharacters(in: .whitespaces), !n.isEmpty else { return nil }
        return n.split(separator: " ").first.map(String.init)
    }

    var body: some View {
        VStack(spacing: 22) {
            Image(systemName: "chevron.left.forwardslash.chevron.right")
                .font(.system(size: 26, weight: .semibold))
                .foregroundStyle(Look.ember)
                .frame(width: 38, height: 38)
            VStack(spacing: 10) {
                if code.needsSignIn {
                    Text("Sign in to use Code")
                        .font(.system(size: 31, weight: .regular, design: .serif))
                        .foregroundStyle(Look.greeting)
                    Text("It works on your PC with full access, so it asks for a second sign-in.")
                        .font(.body)
                        .foregroundStyle(.secondary)
                } else {
                    Text(Greeting.now(firstName: firstName))
                        .font(.system(size: 31, weight: .regular, design: .serif))
                        .foregroundStyle(Look.greeting)
                        .minimumScaleFactor(0.8)
                    if let host = code.host, !host.online {
                        Text("Redstone Code isn't running on the PC right now.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 560)
        .padding(.horizontal, 28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .offset(y: appeared ? 0 : 10)
        .opacity(appeared ? 1 : 0)
        .onAppear { withAnimation(.smooth(duration: 0.6)) { appeared = true } }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("code.home")
    }
}

/// Where a new session starts, as the chat's model pill: the PC user's home folder unless another is picked.
struct CodeFolderMenu: View {
    @Bindable var code: CodeStore
    @State private var typing = false
    @State private var typed = ""

    private var current: String { code.newFolder ?? code.host?.home ?? "" }

    var body: some View {
        Menu {
            Section("Start in") {
                Button {
                    code.newFolder = nil
                } label: {
                    Label("Home folder", systemImage: code.newFolder == nil ? "checkmark" : "house")
                }
                ForEach(code.recentFolders.filter { $0.caseInsensitiveCompare(code.host?.home ?? "") != .orderedSame }, id: \.self) { folder in
                    Button {
                        code.newFolder = folder
                    } label: {
                        Label(code.displayPath(folder), systemImage: folder == code.newFolder ? "checkmark" : "folder")
                    }
                }
            }
            Button {
                typed = code.newFolder ?? ""
                typing = true
            } label: { Label("Other folder…", systemImage: "folder.badge.plus") }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "folder")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Text(code.newFolder.map(CodePaths.fileName) ?? "Home folder")
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 6)
        }
        .accessibilityLabel("Folder: \(code.displayPath(current))")
        .alert("Start in", isPresented: $typing) {
            TextField(code.host?.home ?? #"C:\Users\…"#, text: $typed)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Cancel", role: .cancel) {}
            Button("Use") {
                let f = typed.trimmingCharacters(in: .whitespacesAndNewlines)
                code.newFolder = f.isEmpty ? nil : f
            }
        } message: {
            Text("A folder on the PC. It can move to others as it works.")
        }
    }
}
