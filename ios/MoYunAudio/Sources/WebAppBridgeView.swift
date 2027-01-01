import Foundation
import SwiftUI
import UIKit
import WebKit

final class MoYunSchemeHandler: NSObject, WKURLSchemeHandler {
    private let webRootURL: URL? = Bundle.main.url(forResource: "WebApp", withExtension: nil)

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard
            let root = webRootURL,
            let url = urlSchemeTask.request.url
        else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        var relPath = url.path
        if relPath.isEmpty || relPath == "/" {
            relPath = "/index.html"
        }
        if relPath.hasPrefix("/") {
            relPath.removeFirst()
        }

        let candidate = root.appendingPathComponent(relPath).standardizedFileURL
        let rootPath = root.standardizedFileURL.path
        guard candidate.path.hasPrefix(rootPath) else {
            urlSchemeTask.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }

        guard let data = try? Data(contentsOf: candidate) else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        let mime = mimeType(for: candidate.pathExtension.lowercased())
        let contentType = (mime.hasPrefix("text/") || mime.contains("javascript") || mime.contains("json"))
            ? "\(mime); charset=utf-8"
            : mime
        let response: URLResponse = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": contentType,
                "Content-Length": String(data.count),
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "no-store"
            ]
        ) ?? URLResponse(
            url: url,
            mimeType: mime,
            expectedContentLength: data.count,
            textEncodingName: mime.hasPrefix("text/") || mime.contains("javascript") || mime.contains("json") ? "utf-8" : nil
        )
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private func mimeType(for ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html"
        case "css": return "text/css"
        case "js", "mjs": return "application/javascript"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}

final class WebBridgeCoordinator: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard
            message.name == "moyunNative",
            let body = message.body as? [String: Any],
            let type = body["type"] as? String
        else { return }

        Task { @MainActor in
            switch type {
            case "activateAudioSession":
                AudioSessionManager.shared.activate()
            case "playAudioBase64":
                let base64 = body["base64"] as? String ?? ""
                let rate = Float((body["rate"] as? NSNumber)?.doubleValue ?? 1.0)
                let volume = Float((body["volume"] as? NSNumber)?.doubleValue ?? 1.0)
                let sessionId = (body["sessionId"] as? NSNumber)?.intValue ?? 0
                let voiceBoost = body["voiceBoost"] as? Bool
                NativeAudioPlayer.shared.playBase64Audio(base64, rate: rate, volume: volume, sessionId: sessionId, voiceBoost: voiceBoost)
            case "setNativeVoiceBoost":
                let enabled = body["enabled"] as? Bool ?? false
                NativeAudioPlayer.shared.setVoiceBoost(enabled)
            case "shareFileBase64":
                let rawName = body["filename"] as? String ?? "moyun-export.bin"
                let base64 = body["base64"] as? String ?? ""
                self.presentShareSheet(filename: rawName, base64: base64)
            case "speakNativeText":
                let text = body["text"] as? String ?? ""
                let lang = body["lang"] as? String ?? "zh-CN"
                let rate = Float((body["rate"] as? NSNumber)?.doubleValue ?? 1.0)
                let volume = Float((body["volume"] as? NSNumber)?.doubleValue ?? 1.0)
                let sessionId = (body["sessionId"] as? NSNumber)?.intValue ?? 0
                NativeAudioPlayer.shared.speakText(text, lang: lang, rate: rate, volume: volume, sessionId: sessionId)
            case "stopNativeAudio":
                NativeAudioPlayer.shared.stop()
            case "setNativeVolume":
                let volume = Float((body["volume"] as? NSNumber)?.doubleValue ?? 1.0)
                NativeAudioPlayer.shared.setVolume(volume)
            case "setNativeRate":
                let rate = Float((body["rate"] as? NSNumber)?.doubleValue ?? 1.0)
                NativeAudioPlayer.shared.setRate(rate)
            case "syncLibrary":
                let rawBooks = body["books"] as? [[String: Any]] ?? []
                let books: [NativeBookSummary] = rawBooks.compactMap { dict in
                    guard let id = dict["id"] as? String else { return nil }
                    return NativeBookSummary(
                        id: id,
                        title: dict["title"] as? String ?? "未命名",
                        author: dict["author"] as? String ?? "未知作者",
                        type: dict["type"] as? String ?? "tts",
                        chapterCount: dict["chapterCount"] as? Int ?? 0,
                        chapterIndex: dict["chapterIndex"] as? Int ?? 0
                    )
                }
                let rawChapters = body["chapters"] as? [[String: Any]] ?? []
                let chapters: [NativeChapterSummary] = rawChapters.compactMap { dict in
                    guard let index = dict["index"] as? Int else { return nil }
                    return NativeChapterSummary(
                        index: index,
                        title: dict["title"] as? String ?? "第 \(index + 1) 章"
                    )
                }
                let activeBookId = body["activeBookId"] as? String ?? ""
                NativePlaybackStore.shared.updateLibrary(
                    books: books,
                    activeBookId: activeBookId,
                    chapters: chapters
                )
            case "syncNowPlaying":
                let snap = NativePlaybackSnapshot(
                    bookId: body["bookId"] as? String ?? "",
                    bookTitle: body["bookTitle"] as? String ?? "墨韵听书",
                    author: body["author"] as? String ?? "未知作者",
                    chapterIndex: body["chapterIndex"] as? Int ?? 0,
                    chapterTitle: body["chapterTitle"] as? String ?? "未选择章节",
                    isPlaying: body["isPlaying"] as? Bool ?? false,
                    playbackRate: body["playbackRate"] as? Double ?? 1.0,
                    skipSeconds: body["skipSeconds"] as? Int ?? 15,
                    elapsed: body["elapsed"] as? Double ?? 0,
                    duration: body["duration"] as? Double ?? 1
                )
                NativePlaybackStore.shared.updateNowPlaying(snap)
            default:
                break
            }
        }
    }

    @MainActor
    func dispatchCommand(_ payload: [String: Any]) {
        guard
            let webView,
            let data = try? JSONSerialization.data(withJSONObject: payload),
            let json = String(data: data, encoding: .utf8)
        else { return }
        let js = "window.__moyunNativeCommand && window.__moyunNativeCommand(\(json));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    @MainActor
    func dispatchAudioEvent(_ payload: [String: Any]) {
        guard
            let webView,
            let data = try? JSONSerialization.data(withJSONObject: payload),
            let json = String(data: data, encoding: .utf8)
        else { return }
        let js = "window.__moyunNativeAudioEvent && window.__moyunNativeAudioEvent(\(json));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    @MainActor
    private func presentShareSheet(filename: String, base64: String) {
        guard let data = Data(base64Encoded: base64), !data.isEmpty else { return }
        let safeName = filename
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: "..", with: "_")
        let targetName = safeName.isEmpty ? "moyun-export.bin" : safeName
        let fileURL = FileManager.default.temporaryDirectory.appendingPathComponent(targetName)
        do {
            try data.write(to: fileURL, options: .atomic)
        } catch {
            NSLog("MoYunAudio share write failed: %@", error.localizedDescription)
            return
        }

        let presenter: UIViewController? = {
            if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive }),
               let root = scene.windows.first(where: { $0.isKeyWindow })?.rootViewController {
                var top = root
                while let next = top.presentedViewController {
                    top = next
                }
                return top
            }
            return nil
        }()
        guard let vc = presenter else { return }
        let activity = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
        if let pop = activity.popoverPresentationController {
            pop.sourceView = vc.view
            pop.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 1, height: 1)
            pop.permittedArrowDirections = []
        }
        vc.present(activity, animated: true)
    }
}

struct WebAppBridgeView: UIViewRepresentable {
    func makeCoordinator() -> WebBridgeCoordinator {
        WebBridgeCoordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let contentController = WKUserContentController()
        contentController.add(context.coordinator, name: "moyunNative")

        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        config.setURLSchemeHandler(MoYunSchemeHandler(), forURLScheme: "moyun")
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let webView = WKWebView(frame: .zero, configuration: config)
        if #available(iOS 16.4, *) {
            webView.isInspectable = true
        }
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = .clear
        context.coordinator.webView = webView

        Task { @MainActor in
            NativePlaybackStore.shared.commandHandler = { [weak coordinator = context.coordinator] payload in
                coordinator?.dispatchCommand(payload)
            }
            NativeAudioPlayer.shared.onEvent = { [weak coordinator = context.coordinator] payload in
                coordinator?.dispatchAudioEvent(payload)
            }
        }

        if let startURL = URL(string: "moyun://app/index.html") {
            webView.load(URLRequest(url: startURL))
        }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

struct RootContentView: View {
    var body: some View {
        WebAppBridgeView()
            .ignoresSafeArea()
    }
}
