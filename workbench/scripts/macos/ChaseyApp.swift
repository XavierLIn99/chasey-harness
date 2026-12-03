import AppKit
import WebKit

private let home = URL(string: "http://127.0.0.1:4320/")!
private func isCanvas(_ url: URL?) -> Bool {
    url?.scheme == home.scheme && url?.host == home.host && url?.port == home.port
}

@MainActor
final class ChaseyApp: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private let windowTitle: String = {
        let name = "追追任务管理"
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        guard let version = version?.trimmingCharacters(in: .whitespacesAndNewlines), !version.isEmpty else { return name }
        return "\(name) v\(version)"
    }()
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1220, height: 800),
                                  styleMask: [.titled, .closable, .resizable, .miniaturizable],
                                  backing: .buffered, defer: false)
    private let web: WKWebView = {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addScriptMessageHandler(LocalAssistantBridge(), contentWorld: .page, name: "chaseyLocalAssistant")
        return WKWebView(frame: .zero, configuration: configuration)
    }()
    private var starting = false
    private struct DownloadTarget { let temp: URL; let destination: URL; let overwrite: Bool }
    private var downloads: [ObjectIdentifier: DownloadTarget] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = menu.addItem(withTitle: title, action: nil, keyEquivalent: "")
            let sub = NSMenu(title: title)
            item.submenu = sub
            return sub
        }
        let appMenu = submenu("追追任务管理")
        appMenu.addItem(withTitle: "隐藏追追", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "退出追追", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = submenu("编辑")
        for (name, action, key) in [("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"),
                                    ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: name, action: NSSelectorFromString(action), keyEquivalent: key)
        }
        let view = submenu("显示")
        view.addItem(withTitle: "重新载入", action: #selector(reloadCanvas), keyEquivalent: "r").target = self
        view.addItem(withTitle: "返回", action: #selector(goBack), keyEquivalent: "[").target = self
        let windows = submenu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = menu
        NSApp.windowsMenu = windows

        window.title = windowTitle
        window.minSize = NSSize(width: 640, height: 450)
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("ChaseyMainWindow")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        window.contentView = web
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        startService()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.deminiaturize(nil)
        window.makeKeyAndOrderFront(nil)
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    @objc private func reloadCanvas() { startService() }
    @objc private func goBack() { if web.canGoBack { web.goBack() } }

    // Use the same owner and health checks as the terminal launcher. Closing this UI leaves the service running.
    private func startService() {
        guard !starting else { return }
        let bundle = Bundle.main
        guard let node = bundle.object(forInfoDictionaryKey: "ChaseyNode") as? String,
              let script = bundle.object(forInfoDictionaryKey: "ChaseyService") as? String else {
            showError("启动配置缺失，请重新安装本机 App。")
            return
        }
        starting = true
        window.title = windowTitle + " · 正在连接"
        let worker = Process()
        worker.executableURL = URL(fileURLWithPath: node)
        worker.arguments = [script, "start"]
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = URL(fileURLWithPath: node).deletingLastPathComponent().path + ":/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")
        worker.environment = env
        let pipe = Pipe()
        worker.standardError = pipe
        worker.standardOutput = FileHandle.nullDevice
        worker.terminationHandler = { process in
            let detail = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            DispatchQueue.main.async {
                self.starting = false
                self.window.title = self.windowTitle
                if process.terminationStatus == 0 {
                    let destination = isCanvas(self.web.url) ? self.web.url! : home
                    self.web.load(URLRequest(url: destination, cachePolicy: .reloadIgnoringLocalCacheData))
                } else {
                    self.showError(detail.isEmpty ? "本机服务启动失败。" : detail, retry: true)
                }
            }
        }
        do { try worker.run() }
        catch {
            starting = false
            window.title = windowTitle
            showError(error.localizedDescription, retry: true)
        }
    }

    private func showError(_ message: String, retry: Bool = false) {
        let alert = NSAlert()
        alert.messageText = "追追暂时无法完成操作"
        alert.informativeText = message
        if retry { alert.addButton(withTitle: "重试") }
        alert.addButton(withTitle: "关闭提示")
        alert.beginSheetModal(for: window) { result in
            if retry && result == .alertFirstButtonReturn { self.startService() }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { showError(error.localizedDescription, retry: true) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { startService() }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, isCanvas(url) else {
            if action.navigationType == .linkActivated, let url = action.request.url, ["https", "http"].contains(url.scheme) {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
            return
        }
        if action.shouldPerformDownload {
            decisionHandler(.download)
        } else if action.targetFrame == nil {
            decisionHandler(.cancel)
            webView.load(action.request)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard isCanvas(response.response.url) else { decisionHandler(.cancel); return }
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(disposition.lowercased().hasPrefix("attachment") || !response.canShowMIMEType ? .download : .allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        guard isCanvas(response.url) else { completionHandler(nil); return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else { completionHandler(nil); return }
            do {
                let dir = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: url, create: true)
                let temp = dir.appendingPathComponent("download")
                self.downloads[ObjectIdentifier(download)] = DownloadTarget(temp: temp, destination: url, overwrite: FileManager.default.fileExists(atPath: url.path))
                completionHandler(temp)
            } catch { completionHandler(nil); self.showError(error.localizedDescription) }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let target = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let files = FileManager.default
        defer { try? files.removeItem(at: target.temp.deletingLastPathComponent()) }
        do {
            if target.overwrite && files.fileExists(atPath: target.destination.path) {
                _ = try files.replaceItemAt(target.destination, withItemAt: target.temp)
            } else { try files.moveItem(at: target.temp, to: target.destination) }
        } catch { showError(error.localizedDescription) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let target = downloads.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: target.temp.deletingLastPathComponent())
        }
        if (error as NSError).code != NSURLErrorCancelled { showError(error.localizedDescription) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { result in completionHandler(result == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = prompt
        let input = NSTextField(string: defaultText ?? "")
        input.frame.size = NSSize(width: 300, height: 24)
        alert.accessoryView = input
        alert.window.initialFirstResponder = input
        alert.addButton(withTitle: "保存")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { result in completionHandler(result == .alertFirstButtonReturn ? input.stringValue : nil) }
    }
}

@main
struct ChaseyMain {
    @MainActor static func main() {
        let application = NSApplication.shared
        let delegate = ChaseyApp()
        application.setActivationPolicy(.regular)
        application.delegate = delegate
        withExtendedLifetime(delegate) { application.run() }
    }
}
