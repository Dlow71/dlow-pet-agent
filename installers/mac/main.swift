import AppKit
import CryptoKit
import Foundation

// Release constants are compiled into the signed executable. No runtime feed,
// environment variable or command-line argument can select a different payload.
let verifyOnly = CommandLine.arguments.contains("--verify-only")
let zh = Locale.preferredLanguages.first?.hasPrefix("zh") == true
func tr(_ english: String, _ chinese: String) -> String { zh ? chinese : english }
func trusted(_ url: URL?) -> Bool {
    guard let url, url.user == nil, url.password == nil else { return false }
    if loopbackTest { return url.scheme == "http" && url.host == "127.0.0.1" && url.port == releaseURL.port }
    return url.scheme == "https"
}

final class Installer: NSObject, NSApplicationDelegate, NSWindowDelegate, URLSessionDownloadDelegate, @unchecked Sendable {
    private var window: NSWindow!
    private var status: NSTextField!
    private var button: NSButton!
    private var progress: NSProgressIndicator!
    private var task: URLSessionDownloadTask?
    private var handedOff = false
    private var failed = false
    private let total = String(format: "%.1f MB", Double(releaseSize) / 1e6)
    private lazy var client: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 1800
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        return URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
    }()

    func applicationDidFinishLaunching(_ note: Notification) {
        if verifyOnly { start(); return }
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 450, height: 218),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = tr("Install Waven", "安装 Waven")
        window.delegate = self
        window.isReleasedWhenClosed = false
        let title = NSTextField(labelWithString: "Waven  " + releaseVersion)
        title.frame = NSRect(x: 26, y: 157, width: 400, height: 32)
        title.font = .systemFont(ofSize: 23, weight: .semibold)
        status = NSTextField(wrappingLabelWithString:
            tr("Download \(total), verify the disk image, then drag Waven to Applications.",
               "将下载 \(total) 并校验磁盘映像。打开后，将 Waven 拖到“应用程序”即可。"))
        status.frame = NSRect(x: 26, y: 96, width: 397, height: 54)
        status.textColor = .secondaryLabelColor
        progress = NSProgressIndicator(frame: NSRect(x: 26, y: 80, width: 398, height: 10))
        progress.isIndeterminate = false
        progress.maxValue = Double(releaseSize)
        button = NSButton(title: tr("Download", "开始下载"), target: self, action: #selector(toggle))
        button.frame = NSRect(x: 288, y: 22, width: 142, height: 36)
        button.keyEquivalent = "\r"
        let icon = NSImageView(frame: NSRect(x: 26, y: 22, width: 38, height: 38))
        icon.image = NSApp.applicationIconImage
        for view in [title, status!, progress!, button!, icon] as [NSView] { window.contentView?.addSubview(view) }
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    func windowWillClose(_ notification: Notification) { task?.cancel(); NSApp.terminate(nil) }
    @objc func toggle() {
        if let pending = task { pending.cancel(); return }
        start()
    }
    private func start() {
        guard trusted(releaseURL) else { exit(2) }
        failed = false
        progress?.doubleValue = 0
        status?.stringValue = tr("Connecting…", "正在连接…")
        button?.title = tr("Cancel", "取消")
        task = client.downloadTask(with: releaseURL)
        task?.resume()
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(trusted(request.url) ? request : nil)
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten n: Int64, totalBytesExpectedToWrite size: Int64) {
        guard n <= releaseSize && (size == releaseSize || size < 0) else {
            failed = true; downloadTask.cancel(); return
        }
        progress?.doubleValue = Double(n)
        status?.stringValue = String(format: "%.1f / %@   ·   %.0f%%", Double(n) / 1e6, total, Double(n) * 100 / Double(releaseSize))
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard (downloadTask.response as? HTTPURLResponse)?.statusCode == 200,
              trusted(downloadTask.response?.url), !failed else { failed = true; return }
        do {
            status?.stringValue = tr("Verifying disk image…", "正在校验磁盘映像…")
            let file = try FileHandle(forReadingFrom: location)
            defer { try? file.close() }
            guard try file.seekToEnd() == UInt64(releaseSize) else { failed = true; return }
            try file.seek(toOffset: 0)
            var digest = SHA256()
            while let bytes = try file.read(upToCount: 1024 * 1024), !bytes.isEmpty { digest.update(data: bytes) }
            guard digest.finalize().map({ String(format: "%02x", $0) }).joined() == releaseHash
                else { failed = true; return }
            if verifyOnly { print("Verified \(releaseSize) bytes"); exit(0) }
            let downloads = try FileManager.default.url(for: .downloadsDirectory, in: .userDomainMask,
                                                        appropriateFor: nil, create: true)
            var target = downloads.appendingPathComponent(releaseURL.lastPathComponent)
            if FileManager.default.fileExists(atPath: target.path) {
                target = downloads.appendingPathComponent("Waven-\(releaseVersion)-\(UUID().uuidString.prefix(8)).dmg")
            }
            try FileManager.default.moveItem(at: location, to: target)
            handedOff = NSWorkspace.shared.open(target)
            if !handedOff { NSWorkspace.shared.activateFileViewerSelecting([target]); handedOff = true }
        } catch { failed = true }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if verifyOnly { exit(1) }
        if handedOff { NSApp.terminate(nil); return }
        self.task = nil
        button.title = tr("Retry", "重试")
        if !failed && (error as NSError?)?.code == NSURLErrorCancelled {
            status.stringValue = tr("Download cancelled.", "已取消下载。")
        } else {
            status.stringValue = tr("Download or verification failed. Retry or use the offline disk image.",
                                    "下载或校验失败。请重试，或使用完整离线安装包。")
        }
    }
}
let app = NSApplication.shared
let installer = Installer()
app.delegate = installer
app.setActivationPolicy(verifyOnly ? .prohibited : .regular)
app.run()
