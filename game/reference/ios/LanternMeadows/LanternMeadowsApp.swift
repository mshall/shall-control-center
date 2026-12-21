import SwiftUI
import WebKit

@main
struct LanternMeadowsApp: App {
    var body: some Scene {
        WindowGroup { GameWebView().ignoresSafeArea(.container, edges: .bottom) }
    }
}

struct GameWebView: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(LocalGameSchemeHandler(), forURLScheme: "shallgame")
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.scrollView.bounces = false
        view.isOpaque = false
        view.backgroundColor = .clear
        if let url = URL(string: "shallgame://game/") { view.load(URLRequest(url: url)) }
        return view
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
    final class Coordinator {}
}

final class LocalGameSchemeHandler: NSObject, WKURLSchemeHandler {
    private func reply(_ task: WKURLSchemeTask, _ status: Int, _ body: String) {
        guard let url = task.request.url, let data = body.data(using: .utf8) else { return }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain; charset=utf-8"])!
        task.didReceive(response); task.didReceive(data); task.didFinish()
    }
    private func mimeType(for extensionName: String) -> String {
        switch extensionName.lowercased() {
        case "html": return "text/html"
        case "js": return "text/javascript"
        case "css": return "text/css"
        case "json", "webmanifest": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        default: return "application/octet-stream"
        }
    }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let root = Bundle.main.resourceURL?.appendingPathComponent("www").standardizedFileURL else { reply(task, 404, "Missing game bundle"); return }
        var path = url.path
        if path == "/" { path = "/index.html" }
        if path.hasPrefix("/game/") { path.removeFirst("/game".count) }
        let relative = String(path.drop(while: { $0 == "/" }))
        if relative.isEmpty || relative.contains("..") { reply(task, 403, "Invalid game path"); return }
        let file = root.appendingPathComponent(relative).standardizedFileURL
        if !file.path.hasPrefix(root.path + "/") { reply(task, 403, "Invalid game path"); return }
        guard let data = try? Data(contentsOf: file) else { reply(task, 404, "Game asset not bundled"); return }
        let response = URLResponse(url: url, mimeType: mimeType(for: file.pathExtension), expectedContentLength: data.count, textEncodingName: nil)
        task.didReceive(response); task.didReceive(data); task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
