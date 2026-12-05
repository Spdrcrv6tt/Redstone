import SwiftUI
import WebKit

/// Cloudflare Access sign-in for Redstone Code: Cloudflare's own login page in a web view at `<server>/code`.
/// Once Cloudflare sets the `CF_Authorization` cookie for the server's host, its value is handed back and the
/// sheet closes.
struct AccessSignInSheet: View {
    let url: URL
    var onToken: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var loading = true

    var body: some View {
        NavigationStack {
            AccessWebView(url: url, loading: $loading) { token in
                onToken(token)
                dismiss()
            }
            .ignoresSafeArea(edges: .bottom)
            .overlay {
                if loading { ProgressView().controlSize(.large) }
            }
            .navigationTitle("Sign in with Cloudflare")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                        .accessibilityLabel("Close")
                }
            }
        }
    }
}

private struct AccessWebView: UIViewRepresentable {
    let url: URL
    @Binding var loading: Bool
    var onToken: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(url: url, loading: $loading, onToken: onToken)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        context.coordinator.attach(web)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.detach()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKHTTPCookieStoreObserver {
        private let url: URL
        private let host: String
        private let loading: Binding<Bool>
        private let onToken: (String) -> Void
        private var store: WKHTTPCookieStore?
        /// Old Access cookies are cleared before the page loads, so only a fresh sign-in counts.
        private var ready = false
        private var done = false

        init(url: URL, loading: Binding<Bool>, onToken: @escaping (String) -> Void) {
            self.url = url
            self.host = url.host() ?? ""
            self.loading = loading
            self.onToken = onToken
        }

        func attach(_ web: WKWebView) {
            let store = web.configuration.websiteDataStore.httpCookieStore
            self.store = store
            Task {
                // A stale token from last month would look like a sign-in that just happened.
                for cookie in await store.allCookies() where isAccessCookie(cookie, checkExpiry: false) {
                    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                        store.delete(cookie) { cont.resume() }
                    }
                }
                store.add(self)
                ready = true
                web.load(URLRequest(url: url))
            }
        }

        func detach() {
            store?.remove(self)
        }

        nonisolated func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
            Task { @MainActor in self.check() }
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            loading.wrappedValue = true
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loading.wrappedValue = false
            check()
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            loading.wrappedValue = false
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            loading.wrappedValue = false
        }

        /// A login provider that opens a new window: keep it in this one.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if navigationAction.targetFrame == nil { webView.load(navigationAction.request) }
            return nil
        }

        private func check() {
            guard ready, !done, let store else { return }
            Task {
                let cookies = await store.allCookies()
                guard !done, let cookie = cookies.first(where: { isAccessCookie($0, checkExpiry: true) }), !cookie.value.isEmpty else { return }
                done = true
                onToken(cookie.value)
            }
        }

        /// The Access cookie for the Redstone server itself (not the one on Cloudflare's team domain).
        private func isAccessCookie(_ cookie: HTTPCookie, checkExpiry: Bool) -> Bool {
            guard cookie.name == "CF_Authorization", CodeResponse.cookieDomain(cookie.domain, matches: host) else { return false }
            return !checkExpiry || (cookie.expiresDate.map { $0 > Date() } ?? true)
        }
    }
}
