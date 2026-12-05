import SwiftUI

struct LoginView: View {
    @Environment(Session.self) private var session
    @State private var server = UserDefaults.standard.string(forKey: "server") ?? Session.defaultServer.absoluteString
    @State private var username = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focus: Field?

    enum Field { case server, username, password }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 12) {
                        RedstoneMark().frame(width: 34, height: 34)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Redstone").font(.title2.weight(.semibold))
                            Text("Chat with the models on your own PC.").font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 6)
                    .listRowBackground(Color.clear)
                }
                Section("Server") {
                    TextField("https://redstone.example.com", text: $server)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focus, equals: .server)
                }
                Section("Account") {
                    TextField("Username", text: $username)
                        .textContentType(.username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focus, equals: .username)
                        .submitLabel(.next)
                        .onSubmit { focus = .password }
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .focused($focus, equals: .password)
                        .submitLabel(.go)
                        .onSubmit { Task { await signIn() } }
                }
                if let error {
                    Section {
                        Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                    }
                }
                Section {
                    Button {
                        Task { await signIn() }
                    } label: {
                        HStack {
                            Spacer()
                            if busy { ProgressView() } else { Text("Sign In").fontWeight(.semibold) }
                            Spacer()
                        }
                    }
                    .disabled(busy || username.isEmpty || password.isEmpty)
                }
            }
            .navigationTitle("Sign In")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private func signIn() async {
        var text = server.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.hasPrefix("http") { text = "https://" + text }
        guard let url = URL(string: text) else {
            error = "That server address isn't valid."
            return
        }
        busy = true
        error = nil
        do {
            try await session.signIn(server: url, username: username, password: password)
        } catch {
            self.error = error.localizedDescription
        }
        busy = false
    }
}

/// The Redstone mark: a square turned 45 degrees, split into four reds.
struct RedstoneMark: View {
    var body: some View {
        Canvas { ctx, size in
            let c = CGPoint(x: size.width / 2, y: size.height / 2)
            let r = min(size.width, size.height) * 0.46
            let top = CGPoint(x: c.x, y: c.y - r), right = CGPoint(x: c.x + r, y: c.y)
            let bottom = CGPoint(x: c.x, y: c.y + r), left = CGPoint(x: c.x - r, y: c.y)
            let faces: [(CGPoint, CGPoint, Color)] = [
                (top, right, Color(red: 0.94, green: 0.17, blue: 0.18)),
                (right, bottom, Color(red: 0.77, green: 0.12, blue: 0.13)),
                (bottom, left, Color(red: 0.42, green: 0.07, blue: 0.08)),
                (left, top, Color(red: 0.64, green: 0.09, blue: 0.11)),
            ]
            for (a, b, color) in faces {
                var p = Path()
                p.move(to: c)
                p.addLine(to: a)
                p.addLine(to: b)
                p.closeSubpath()
                ctx.fill(p, with: .color(color))
            }
        }
        .accessibilityHidden(true)
    }
}
