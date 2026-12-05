import SwiftUI

struct LoginView: View {
    @Environment(Session.self) private var session
    @State private var server = UserDefaults.standard.string(forKey: "server") ?? Session.defaultServer.absoluteString
    @State private var username = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var showServer = false
    @FocusState private var focus: Field?

    enum Field { case server, username, password }

    var body: some View {
        ZStack {
            Look.canvas.ignoresSafeArea()
            EmberGlow(intensity: 0.6)
                .frame(maxHeight: .infinity, alignment: .bottom)
                .ignoresSafeArea()
            ScrollView {
                VStack(spacing: 14) {
                    RedstoneMark().frame(width: 44, height: 44).padding(.top, 90)
                    Text("Redstone").font(.system(size: 30, weight: .regular))
                    Text("Chat with the models on your own PC.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .padding(.bottom, 24)

                    GlassEffectContainer(spacing: 12) {
                        VStack(spacing: 12) {
                            if showServer {
                                field {
                                    TextField("Server", text: $server)
                                        .keyboardType(.URL)
                                        .textContentType(.URL)
                                        .textInputAutocapitalization(.never)
                                        .autocorrectionDisabled()
                                        .focused($focus, equals: .server)
                                }
                                .transition(.opacity.combined(with: .move(edge: .top)))
                            }
                            field {
                                TextField("Username", text: $username)
                                    .textContentType(.username)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                                    .focused($focus, equals: .username)
                                    .submitLabel(.next)
                                    .onSubmit { focus = .password }
                            }
                            field {
                                SecureField("Password", text: $password)
                                    .textContentType(.password)
                                    .focused($focus, equals: .password)
                                    .submitLabel(.go)
                                    .onSubmit { Task { await signIn() } }
                            }
                        }
                    }
                    if let error {
                        Text(error).font(.footnote).foregroundStyle(Look.ember).multilineTextAlignment(.center)
                    }
                    Button {
                        Task { await signIn() }
                    } label: {
                        Group {
                            if busy { ProgressView().tint(.white) } else { Text("Sign In").font(.body.weight(.semibold)) }
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: 30)
                    }
                    .buttonStyle(.glassProminent)
                    .controlSize(.large)
                    .tint(Look.ember)
                    .disabled(busy)
                    .padding(.top, 6)

                    Button(showServer ? "Hide server address" : "Use a different server") {
                        withAnimation(.smooth) { showServer.toggle() }
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.top, 4)
                }
                .padding(.horizontal, 28)
                .frame(maxWidth: 440)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
    }

    private func field<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content()
            .padding(.horizontal, 20)
            .frame(height: 54)
            .contentShape(Capsule())
            .glassEffect(.regular.interactive(), in: Capsule())
    }

    private func signIn() async {
        guard !username.isEmpty, !password.isEmpty else {
            error = "Enter your username and password."
            return
        }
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
