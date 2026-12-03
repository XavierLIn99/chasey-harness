import AppKit
import WebKit

// The desktop page can check or open these two clients. Task text stays out of shell commands.
@MainActor
final class LocalAssistantBridge: NSObject, WKScriptMessageHandlerWithReply {
    private enum Client: String { case claude, harness }
    private enum Target {
        case desktop(URL)
        case cli(URL)
    }

    private func locate(_ client: Client) -> Target? {
        if client == .harness, let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.deepseek.dsh") {
            return .desktop(app)
        }
        let files = FileManager.default
        let command = client == .claude ? "claude" : "dsh"
        var directories = [files.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin").path,
                           "/opt/homebrew/bin", "/usr/local/bin"]
        directories += (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map(String.init)
        for directory in directories where directory.hasPrefix("/") {
            let candidate = URL(fileURLWithPath: directory).appendingPathComponent(command)
            var isDirectory: ObjCBool = false
            if files.fileExists(atPath: candidate.path, isDirectory: &isDirectory),
               !isDirectory.boolValue, files.isExecutableFile(atPath: candidate.path) { return .cli(candidate) }
        }
        return nil
    }

    private func open(_ target: Target, client: Client, completion: @escaping (Error?) -> Void) throws {
        let config = NSWorkspace.OpenConfiguration()
        switch target {
        case .desktop(let app):
            NSWorkspace.shared.openApplication(at: app, configuration: config) { _, error in completion(error) }
        case .cli(let executable):
            guard let terminal = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Terminal") else {
                throw NSError(domain: "Chasey", code: 1, userInfo: [NSLocalizedDescriptionKey: "找不到 macOS 终端。"])
            }
            let files = FileManager.default
            let support = try files.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                .appendingPathComponent("追追任务管理", isDirectory: true)
            let workspace = support.appendingPathComponent("助手工作区", isDirectory: true)
            try files.createDirectory(at: workspace, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let script = support.appendingPathComponent(client.rawValue + ".command")
            func quote(_ s: String) -> String { "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'" }
            let node = (Bundle.main.object(forInfoDictionaryKey: "ChaseyNode") as? String ?? "/usr/bin/node") as NSString
            let path = quote(node.deletingLastPathComponent + ":" + executable.deletingLastPathComponent().path)
            let text = "#!/bin/sh\nexport PATH=" + path + ":\"$PATH\"\ncd " + quote(workspace.path)
                + " || exit 1\nexec " + quote(executable.path) + (client == .harness ? " web\n" : "\n")
            try Data(text.utf8).write(to: script, options: .atomic)
            try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: script.path)
            NSWorkspace.shared.open([script], withApplicationAt: terminal, configuration: config) { _, error in completion(error) }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1", origin.port == 4320,
              let body = message.body as? [String: String], let action = body["action"] else {
            replyHandler(nil, "无法处理本机助手请求。"); return
        }
        if action == "choose-directory" || action == "choose-tool" {
            let directory = action == "choose-directory"
            let kind = body["kind"]
            guard directory || kind == "app" || kind == "python" else {
                replyHandler(nil, "请选择应用程序或 Python 解释器。"); return
            }
            let panel = NSOpenPanel()
            panel.canChooseFiles = !directory
            panel.canChooseDirectories = directory
            panel.allowsMultipleSelection = false
            panel.canCreateDirectories = false
            if directory {
                panel.prompt = "选择文件夹"
            } else {
                panel.resolvesAliases = false
                panel.treatsFilePackagesAsDirectories = false
                panel.prompt = kind == "app" ? "选择应用" : "选择 Python"
                if kind == "app" { panel.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true) }
            }
            panel.begin { response in replyHandler(response == .OK ? panel.url?.path : nil, nil) }
            return
        }
        guard let name = body["client"], let client = Client(rawValue: name), ["check", "open"].contains(action) else {
            replyHandler(nil, "无法处理本机助手请求。"); return
        }
        let target = locate(client)
        if action == "check" { replyHandler(target != nil, nil); return }
        guard let target else { replyHandler(nil, "这台 Mac 上没有找到所选客户端。"); return }
        do {
            try open(target, client: client) { error in
                if let error { replyHandler(nil, error.localizedDescription) } else { replyHandler(true, nil) }
            }
        } catch { replyHandler(nil, error.localizedDescription) }
    }
}
