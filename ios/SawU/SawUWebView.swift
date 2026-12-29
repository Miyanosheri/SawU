import SwiftUI
import UIKit
import WebKit

struct SawUWebViewContainer: UIViewRepresentable {
    @ObservedObject var model: SawUAppModel

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(context.coordinator, name: "sawu")
        let bridge = """
        window.__sawuNativeAudio = true;
        window.__sawuNativeCallState = function(state) {
          if (state === 'microphonePermissionDenied' && typeof window.toast === 'function') window.toast('请在系统设置中允许 SawU 使用麦克风');
          else if ((state === 'callKitEnded' || state === 'callKitReset') && typeof window.sawuNativeCallEnded === 'function') window.sawuNativeCallEnded();
          else if ((state === 'callKitMuted' || state === 'callKitUnmuted') && typeof window.sawuNativeMicState === 'function') window.sawuNativeMicState(state === 'callKitMuted');
          else if (state && /Failed:|failed|Unavailable|Denied|microphonePermissionDenied|audioConfigurationFailed/i.test(state)) {
            console.warn('SawU native call:', state);
            if (typeof window.sawuNativeAudioFallback === 'function') window.sawuNativeAudioFallback();
          }
        };
        window.receiveNativePCM = function(base64, sampleRate) {
          if (typeof window.sawuHandleNativePCM === 'function') {
            window.sawuHandleNativePCM(base64, sampleRate);
          }
        };
        window.addEventListener('message', function(e) {
          if (e.data && e.data.type === 'sawu-widget-action') {
            if (e.data.action === 'end' && typeof window.endCall === 'function') window.endCall();
            if (e.data.action === 'toggleMic' && typeof window.toggleMic === 'function') window.toggleMic();
          }
        });
        """
        config.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.load(URLRequest(url: URL(string: "https://your-sawu-domain.example.com")!))
        context.coordinator.webView = web
        model.onNativePCM = { [weak web] data, sampleRate in
            let b64 = data.base64EncodedString()
            DispatchQueue.main.async {
                web?.evaluateJavaScript("window.receiveNativePCM && window.receiveNativePCM('\(b64)', \(sampleRate));", completionHandler: nil)
            }
        }
        model.onNativeCallState = { [weak web] state in
            let encoded = try? JSONSerialization.data(withJSONObject: state, options: [.fragmentsAllowed])
            let json = encoded.flatMap { String(data: $0, encoding: .utf8) } ?? "\"nativeCallState\""
            DispatchQueue.main.async {
                web?.evaluateJavaScript("window.__sawuNativeCallState && window.__sawuNativeCallState(\(json));", completionHandler: nil)
            }
        }
        NotificationCenter.default.addObserver(context.coordinator, selector: #selector(Coordinator.widgetAction(_:)), name: .sawuWidgetAction, object: nil)
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
        let model: SawUAppModel
        weak var webView: WKWebView?
        private var pageReady = false
        private var queuedWidgetAction: String?
        init(model: SawUAppModel) { self.model = model }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "sawu" else { return }
            Task { @MainActor in model.handleBridge(message.body) }
        }

        @available(iOS 15.0, *)
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(.grant)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            pageReady = true
            if let action = queuedWidgetAction { queuedWidgetAction = nil; dispatchWidgetAction(action) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
            if url.scheme == "sawu" { model.handle(url: url); decisionHandler(.cancel); return }
            if url.host == "your-sawu-domain.example.com" || url.scheme == "about" { decisionHandler(.allow) }
            else { decisionHandler(.cancel); UIApplication.shared.open(url) }
        }

        @objc func widgetAction(_ notification: Notification) {
            guard let action = notification.object as? String else { return }
            guard pageReady else { queuedWidgetAction = action; return }
            dispatchWidgetAction(action)
        }

        private func dispatchWidgetAction(_ action: String) {
            let js = "window.postMessage({type:'sawu-widget-action',action:'\(action)'}, '*');"
            webView?.evaluateJavaScript(js)
        }
    }
}
