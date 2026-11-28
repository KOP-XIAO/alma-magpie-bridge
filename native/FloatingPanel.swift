import AppKit
import WebKit

private struct PanelRequest: Decodable {
    let url: URL
    let width: CGFloat?

    var isLocalBridge: Bool {
        url.scheme == "http" && ["127.0.0.1", "localhost", "[::1]", "::1"].contains(url.host ?? "") &&
            url.user == nil && url.password == nil && url.path == "/"
    }
}

private final class FloatingPanel: NSPanel {
    // Clicking the panel can give it keyboard focus without activating its app.
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

// A dedicated bottom edge keeps window gestures outside the bridge's hit targets.
private final class PanelEdge: NSView {
    static let height: CGFloat = 22
    private let closeButton = NSButton()
    private var hovering = false
    private var hoverArea: NSTrackingArea?

    override init(frame: NSRect) {
        super.init(frame: frame)
        toolTip = "Drag to move Magpie"
        closeButton.isBordered = false
        closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close Magpie")
        closeButton.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 10, weight: .semibold)
        closeButton.imagePosition = .imageOnly
        closeButton.setAccessibilityLabel("Close Magpie")
        closeButton.toolTip = "Close Magpie (⌘W)"
        closeButton.keyEquivalent = "w"
        closeButton.keyEquivalentModifierMask = .command
        closeButton.target = self
        closeButton.action = #selector(closeWindow)
        closeButton.wantsLayer = true
        closeButton.layer?.cornerRadius = 5
        closeButton.translatesAutoresizingMaskIntoConstraints = false
        addSubview(closeButton)
        NSLayoutConstraint.activate([
            closeButton.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -7),
            closeButton.centerYAnchor.constraint(equalTo: centerYAnchor),
            closeButton.widthAnchor.constraint(equalToConstant: 24),
            closeButton.heightAnchor.constraint(equalToConstant: 17),
        ])
        styleCloseButton()
    }

    required init?(coder: NSCoder) { fatalError("PanelEdge is created programmatically") }
    @objc private func closeWindow() { window?.close() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area = hoverArea { removeTrackingArea(area) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area)
        hoverArea = area
    }

    private func setHover(_ value: Bool) {
        hovering = value
        styleCloseButton()
        needsDisplay = true
    }
    private func styleCloseButton() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            closeButton.contentTintColor = NSColor.systemRed.withAlphaComponent(hovering ? 1 : 0.85)
            closeButton.layer?.backgroundColor = NSColor.systemRed.withAlphaComponent(hovering ? 0.24 : 0.11).cgColor
        }
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        styleCloseButton()
    }

    override func mouseEntered(with event: NSEvent) { setHover(true) }
    override func mouseExited(with event: NSEvent) { setHover(false) }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        bounds.fill()
        NSColor.secondaryLabelColor.withAlphaComponent(hovering ? 0.8 : 0.35).setFill()
        let grip = NSRect(x: bounds.midX - 12, y: bounds.midY - 1.5, width: 24, height: 3)
        NSBezierPath(roundedRect: grip, xRadius: 1.5, yRadius: 1.5).fill()
    }
}

private final class PanelDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate {
    private var panel: NSPanel?
    private var webView: WKWebView?
    private let pageSlot = NSView()
    private var bridgeURL: URL?
    private let files = FileManager.default

    func application(_ application: NSApplication, open urls: [URL]) {
        let folder = files.homeDirectoryForCurrentUser.appendingPathComponent("Library/Caches/org.alma-magpie.FloatingPanel/requests").standardizedFileURL.path
        for file in urls {
            guard file.isFileURL, file.pathExtension == "magpiepanel",
                  file.deletingLastPathComponent().standardizedFileURL.path == folder,
                  let data = try? Data(contentsOf: file),
                  let request = try? JSONDecoder().decode(PanelRequest.self, from: data),
                  request.isLocalBridge else { continue }
            show(request)
            // The launcher waits for a visible window before reporting success.
            if panel?.isVisible == true { try? files.removeItem(at: file) }
        }
    }

    private func show(_ request: PanelRequest) {
        if panel == nil {
            guard let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main else { return }
            let visible = screen.visibleFrame
            let panel = FloatingPanel(contentRect: .zero, styleMask: [.borderless, .resizable, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.title = "Magpie"
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = true
            panel.isFloatingPanel = true
            panel.level = .floating
            panel.hidesOnDeactivate = false
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel.isReleasedWhenClosed = false
            panel.delegate = self
            let width = min(max(request.width ?? 420, 240), visible.width)
            // visibleFrame already excludes the menu bar and a visible Dock.
            let topInset: CGFloat = 12
            let bottomInset: CGFloat = 6
            let frame = NSRect(x: max(visible.minX, visible.maxX - width - 12),
                               y: visible.minY + bottomInset,
                               width: width, height: visible.height - topInset - bottomInset)
            panel.setFrame(frame, display: false)
            panel.contentMinSize = NSSize(width: 220, height: 160 + PanelEdge.height)
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .default()
            let webView = WKWebView(frame: .zero, configuration: config)
            webView.navigationDelegate = self
            let surface = NSView()
            surface.wantsLayer = true
            surface.layer?.cornerRadius = 9
            surface.layer?.masksToBounds = true
            let edge = PanelEdge(frame: .zero)
            for view in [pageSlot, edge] {
                view.translatesAutoresizingMaskIntoConstraints = false
                surface.addSubview(view)
            }
            NSLayoutConstraint.activate([
                pageSlot.topAnchor.constraint(equalTo: surface.topAnchor),
                pageSlot.leadingAnchor.constraint(equalTo: surface.leadingAnchor),
                pageSlot.trailingAnchor.constraint(equalTo: surface.trailingAnchor),
                pageSlot.bottomAnchor.constraint(equalTo: edge.topAnchor),
                edge.heightAnchor.constraint(equalToConstant: PanelEdge.height),
                edge.leadingAnchor.constraint(equalTo: surface.leadingAnchor),
                edge.trailingAnchor.constraint(equalTo: surface.trailingAnchor),
                edge.bottomAnchor.constraint(equalTo: surface.bottomAnchor),
            ])
            panel.contentView = surface
            self.webView = webView
            self.panel = panel
        }
        if request.url != bridgeURL || webView?.url == nil || webView?.superview !== pageSlot {
            bridgeURL = request.url
            retryLoad()
        }
        panel?.orderFrontRegardless()
    }

    private func setPage(_ view: NSView) {
        guard view.superview !== pageSlot else { return }
        pageSlot.subviews.forEach { $0.removeFromSuperview() }
        view.frame = pageSlot.bounds
        view.autoresizingMask = [.width, .height]
        pageSlot.addSubview(view)
    }

    @objc private func retryLoad() {
        guard let url = bridgeURL, let webView = webView else { return }
        setPage(webView)
        webView.load(URLRequest(url: url))
    }

    private func displayLoadError(_ error: Error) {
        let failure = error as NSError
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        let heading = NSTextField(labelWithString: "Magpie couldn’t load the local bridge.")
        heading.font = .boldSystemFont(ofSize: NSFont.systemFontSize)
        let detail = NSTextField(wrappingLabelWithString: error.localizedDescription)
        let retry = NSButton(title: "Try Again", target: self, action: #selector(retryLoad))
        let stack = NSStackView(views: [heading, detail, retry])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        let content = NSView()
        content.wantsLayer = true
        content.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -16),
            stack.centerYAnchor.constraint(equalTo: content.centerYAnchor),
        ])
        setPage(content)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        displayLoadError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        displayLoadError(error)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, let bridge = bridgeURL,
              url.scheme == bridge.scheme, url.host == bridge.host, url.port == bridge.port,
              url.user == nil, url.password == nil, url.path == bridge.path,
              navigationAction.targetFrame?.isMainFrame == true else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func windowWillClose(_ notification: Notification) { NSApp.terminate(nil) }
}

let application = NSApplication.shared
private let delegate = PanelDelegate()
application.setActivationPolicy(.accessory)
application.delegate = delegate
application.run()
