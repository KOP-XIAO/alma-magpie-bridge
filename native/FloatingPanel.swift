import AppKit
import WebKit

private struct PanelRequest: Decodable {
    let url: URL
    let width: CGFloat?
    let height: CGFloat?
    let action: String?
    let resetFrame: Bool?

    var isLocalBridge: Bool {
        url.scheme == "http" && ["127.0.0.1", "localhost", "[::1]", "::1"].contains(url.host ?? "") &&
            url.user == nil && url.password == nil && url.path == "/"
    }
}

private func colorFromHex(_ hex: String?) -> NSColor? {
    guard let raw = hex?.trimmingCharacters(in: .whitespacesAndNewlines),
          raw.hasPrefix("#") else { return nil }
    let digits = String(raw.dropFirst())
    guard digits.count == 6, let value = UInt64(digits, radix: 16) else { return nil }
    let r = CGFloat((value >> 16) & 0xff) / 255.0
    let g = CGFloat((value >> 8) & 0xff) / 255.0
    let b = CGFloat(value & 0xff) / 255.0
    return NSColor(srgbRed: r, green: g, blue: b, alpha: 1.0)
}

private final class FloatingPanel: NSPanel {
    var onReload: (() -> Void)?

    // Clicking the panel can give it keyboard focus without activating its app.
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        close()
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.type == .keyDown,
           event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
           event.charactersIgnoringModifiers?.lowercased() == "r" {
            onReload?()
            return true
        }
        return super.performKeyEquivalent(with: event)
    }
}

private final class EdgeIconButton: NSButton {
    var onStateChanged: (() -> Void)?
    private(set) var isHovered = false
    private(set) var isPressed = false
    private var hoverArea: NSTrackingArea?

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area = hoverArea { removeTrackingArea(area) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area)
        hoverArea = area
    }

    override func mouseEntered(with event: NSEvent) {
        isHovered = true
        onStateChanged?()
    }

    override func mouseExited(with event: NSEvent) {
        isHovered = false
        onStateChanged?()
    }

    override func mouseDown(with event: NSEvent) {
        isPressed = true
        onStateChanged?()
        super.mouseDown(with: event)
        isPressed = false
        onStateChanged?()
    }
}

// A dedicated bottom edge keeps window gestures outside the bridge's hit targets.
private final class PanelEdge: NSView {
    static let height: CGFloat = 24
    private let pinButton = EdgeIconButton()
    private let closeButton = EdgeIconButton()
    private var hovering = false
    private var hoverArea: NSTrackingArea?

    var onTogglePin: (() -> Void)?
    var onResetFrame: (() -> Void)?
    var isPinned = true {
        didSet { styleButtons() }
    }
    var customBackground: NSColor? {
        didSet {
            styleButtons()
            needsDisplay = true
        }
    }

    override init(frame: NSRect) {
        super.init(frame: frame)
        toolTip = "Drag to move Magpie (double-click to reset)"

        pinButton.isBordered = false
        pinButton.imagePosition = .imageOnly
        pinButton.setAccessibilityLabel("Toggle Always on Top")
        pinButton.target = self
        pinButton.action = #selector(togglePin)
        pinButton.wantsLayer = true
        pinButton.layer?.cornerRadius = 9
        pinButton.translatesAutoresizingMaskIntoConstraints = false
        pinButton.onStateChanged = { [weak self] in self?.styleButtons() }
        addSubview(pinButton)

        closeButton.isBordered = false
        closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close Magpie")
        closeButton.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 8.5, weight: .bold)
        closeButton.imagePosition = .imageOnly
        closeButton.setAccessibilityLabel("Close Magpie")
        closeButton.toolTip = "Close Magpie (⌘W / Esc)"
        closeButton.keyEquivalent = "w"
        closeButton.keyEquivalentModifierMask = .command
        closeButton.target = self
        closeButton.action = #selector(closeWindow)
        closeButton.wantsLayer = true
        closeButton.layer?.cornerRadius = 9
        closeButton.translatesAutoresizingMaskIntoConstraints = false
        closeButton.onStateChanged = { [weak self] in self?.styleButtons() }
        addSubview(closeButton)

        NSLayoutConstraint.activate([
            pinButton.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            pinButton.centerYAnchor.constraint(equalTo: centerYAnchor),
            pinButton.widthAnchor.constraint(equalToConstant: 18),
            pinButton.heightAnchor.constraint(equalToConstant: 18),

            closeButton.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            closeButton.centerYAnchor.constraint(equalTo: centerYAnchor),
            closeButton.widthAnchor.constraint(equalToConstant: 18),
            closeButton.heightAnchor.constraint(equalToConstant: 18),
        ])
        styleButtons()
    }

    required init?(coder: NSCoder) { fatalError("PanelEdge is created programmatically") }
    @objc private func togglePin() { onTogglePin?() }
    @objc private func closeWindow() { window?.close() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 {
            onResetFrame?()
            return
        }
        window?.performDrag(with: event)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area = hoverArea { removeTrackingArea(area) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area)
        hoverArea = area
    }

    private func setHover(_ value: Bool) {
        hovering = value
        styleButtons()
        needsDisplay = true
    }

    private func styleButtons() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            let symbol = isPinned ? "pin.fill" : "pin"
            pinButton.image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Always on Top")
            pinButton.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 9, weight: .semibold)
            pinButton.toolTip = isPinned ? "Always on Top (click to unpin)" : "Floating Unpinned (click to pin on top)"
            if isPinned {
                let tintAlpha: CGFloat = pinButton.isHovered ? 1.0 : 0.82
                let bgAlpha: CGFloat = pinButton.isPressed ? 0.28 : (pinButton.isHovered ? 0.22 : (hovering ? 0.14 : 0.10))
                pinButton.contentTintColor = NSColor.controlAccentColor.withAlphaComponent(tintAlpha)
                pinButton.layer?.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(bgAlpha).cgColor
            } else {
                let tintAlpha: CGFloat = pinButton.isHovered ? 0.90 : (hovering ? 0.72 : 0.48)
                let bgAlpha: CGFloat = pinButton.isPressed ? 0.14 : (pinButton.isHovered ? 0.08 : 0.0)
                pinButton.contentTintColor = NSColor.secondaryLabelColor.withAlphaComponent(tintAlpha)
                pinButton.layer?.backgroundColor = NSColor.labelColor.withAlphaComponent(bgAlpha).cgColor
            }

            if closeButton.isPressed {
                closeButton.contentTintColor = .white
                closeButton.layer?.backgroundColor = NSColor(srgbRed: 224.0 / 255.0, green: 68.0 / 255.0, blue: 62.0 / 255.0, alpha: 0.96).cgColor
            } else if closeButton.isHovered {
                closeButton.contentTintColor = .white
                closeButton.layer?.backgroundColor = NSColor(srgbRed: 1.0, green: 95.0 / 255.0, blue: 87.0 / 255.0, alpha: 0.92).cgColor
            } else {
                closeButton.contentTintColor = NSColor.secondaryLabelColor.withAlphaComponent(hovering ? 0.78 : 0.52)
                closeButton.layer?.backgroundColor = NSColor.labelColor.withAlphaComponent(hovering ? 0.06 : 0.0).cgColor
            }
        }
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        styleButtons()
    }

    override func mouseEntered(with event: NSEvent) { setHover(true) }
    override func mouseExited(with event: NSEvent) { setHover(false) }

    override func draw(_ dirtyRect: NSRect) {
        (customBackground ?? NSColor.windowBackgroundColor).setFill()
        bounds.fill()
        NSColor.separatorColor.withAlphaComponent(0.32).setFill()
        NSRect(x: 0, y: bounds.height - 0.5, width: bounds.width, height: 0.5).fill()
        NSColor.secondaryLabelColor.withAlphaComponent(hovering ? 0.54 : 0.26).setFill()
        let grip = NSRect(x: bounds.midX - 14, y: bounds.midY - 1.5, width: 28, height: 3)
        NSBezierPath(roundedRect: grip, xRadius: 1.5, yRadius: 1.5).fill()
    }
}

private final class PanelDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var panel: FloatingPanel?
    private var webView: WKWebView?
    private var edgeView: PanelEdge?
    private let pageSlot = NSView()
    private var bridgeURL: URL?
    private let pinnedDefaultsKey = "MagpieFloatingPanelPinned"
    private lazy var isPinned: Bool = {
        if UserDefaults.standard.object(forKey: pinnedDefaultsKey) == nil {
            return true
        }
        return UserDefaults.standard.bool(forKey: pinnedDefaultsKey)
    }()
    private let files = FileManager.default
    private let frameDefaultsKey = "MagpieFloatingPanelFrame"

    func application(_ application: NSApplication, open urls: [URL]) {
        let folder = files.homeDirectoryForCurrentUser.appendingPathComponent("Library/Caches/org.alma-magpie.FloatingPanel/requests").standardizedFileURL.path
        for file in urls {
            guard file.isFileURL, file.pathExtension == "magpiepanel",
                  file.deletingLastPathComponent().standardizedFileURL.path == folder,
                  let data = try? Data(contentsOf: file),
                  let request = try? JSONDecoder().decode(PanelRequest.self, from: data),
                  request.isLocalBridge else { continue }
            let action = request.action ?? "show"
            if action == "close" || (action == "toggle" && panel?.isVisible == true) {
                try? files.removeItem(at: file)
                if let p = panel { p.close() } else { NSApp.terminate(nil) }
                continue
            }
            show(request)
            // The launcher waits for a visible window before reporting success.
            if panel?.isVisible == true {
                try? files.removeItem(at: file)
            } else if NSScreen.screens.isEmpty && NSScreen.main == nil {
                try? files.removeItem(at: file)
                NSApp.terminate(nil)
            }
        }
    }

    private func defaultFrame(width: CGFloat?, on screen: NSScreen) -> NSRect {
        let visible = screen.visibleFrame
        let targetWidth = min(max(width ?? 420, 240), visible.width)
        // visibleFrame already excludes the menu bar and a visible Dock.
        let topInset: CGFloat = 12
        let bottomInset: CGFloat = 6
        return NSRect(
            x: max(visible.minX, visible.maxX - targetWidth - 12),
            y: visible.minY + bottomInset,
            width: targetWidth,
            height: max(160 + PanelEdge.height, visible.height - topInset - bottomInset)
        )
    }

    private func clampFrame(_ frame: NSRect, onto visible: NSRect) -> NSRect {
        let w = min(max(frame.width, 220), visible.width)
        let h = min(max(frame.height, 160 + PanelEdge.height), visible.height)
        let x = min(max(frame.minX, visible.minX), max(visible.minX, visible.maxX - w))
        let y = min(max(frame.minY, visible.minY), max(visible.minY, visible.maxY - h))
        return NSRect(x: x, y: y, width: w, height: h)
    }

    private func restoredFrame(width: CGFloat?, on screen: NSScreen, reset: Bool) -> NSRect {
        let fallback = defaultFrame(width: width, on: screen)
        if reset {
            UserDefaults.standard.removeObject(forKey: frameDefaultsKey)
            return fallback
        }
        guard let raw = UserDefaults.standard.string(forKey: frameDefaultsKey) else { return fallback }
        let saved = NSRectFromString(raw)
        guard !saved.isEmpty, saved.width >= 220, saved.height >= 160 + PanelEdge.height else { return fallback }
        let targetScreen = NSScreen.screens.first(where: { $0.visibleFrame.intersects(saved) }) ?? screen
        return clampFrame(saved, onto: targetScreen.visibleFrame)
    }

    private func ensurePanelOnScreen() {
        guard let panel = panel else { return }
        let isVisibleAnywhere = NSScreen.screens.contains { screen in
            let hit = screen.visibleFrame.intersection(panel.frame)
            return hit.width >= 40 && hit.height >= 40
        }
        guard !isVisibleAnywhere,
              let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main ?? NSScreen.screens.first else {
            return
        }
        panel.setFrame(clampFrame(panel.frame, onto: screen.visibleFrame), display: true)
    }

    private func savePanelFrame() {
        guard let panel = panel else { return }
        UserDefaults.standard.set(NSStringFromRect(panel.frame), forKey: frameDefaultsKey)
    }

    private func resetPanelFrame(width: CGFloat? = nil) {
        guard let panel = panel else { return }
        UserDefaults.standard.removeObject(forKey: frameDefaultsKey)
        let screen = panel.screen
            ?? NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) })
            ?? NSScreen.main
            ?? NSScreen.screens.first
        guard let target = screen else { return }
        let rect = defaultFrame(width: width ?? panel.frame.width, on: target)
        panel.setFrame(rect, display: true, animate: true)
        savePanelFrame()
    }

    private func applyPinnedState() {
        panel?.isFloatingPanel = isPinned
        panel?.level = isPinned ? .floating : .normal
        edgeView?.isPinned = isPinned
    }

    private func show(_ request: PanelRequest) {
        if panel == nil {
            guard let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main ?? NSScreen.screens.first else { return }
            let panel = FloatingPanel(contentRect: .zero, styleMask: [.borderless, .resizable, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.title = "Magpie"
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = true
            panel.hidesOnDeactivate = false
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel.isReleasedWhenClosed = false
            panel.delegate = self
            let initialFrame = restoredFrame(width: request.width, on: screen, reset: request.resetFrame == true)
            panel.setFrame(initialFrame, display: false)
            panel.contentMinSize = NSSize(width: 220, height: 160 + PanelEdge.height)

            let config = WKWebViewConfiguration()
            config.websiteDataStore = .default()
            config.userContentController.add(self, name: "magpieTheme")
            config.userContentController.add(self, name: "magpieOpenUrl")
            let webView = WKWebView(frame: .zero, configuration: config)
            webView.navigationDelegate = self

            let surface = NSView()
            surface.wantsLayer = true
            surface.layer?.cornerRadius = 9
            surface.layer?.masksToBounds = true

            let edge = PanelEdge(frame: .zero)
            edge.isPinned = isPinned
            edge.onTogglePin = { [weak self] in
                guard let self else { return }
                self.isPinned.toggle()
                UserDefaults.standard.set(self.isPinned, forKey: self.pinnedDefaultsKey)
                self.applyPinnedState()
            }
            edge.onResetFrame = { [weak self] in
                self?.resetPanelFrame(width: request.width)
            }

            panel.onReload = { [weak self] in
                self?.retryLoad()
            }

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
            self.edgeView = edge
            self.panel = panel
            applyPinnedState()
        } else {
            if request.resetFrame == true {
                resetPanelFrame(width: request.width)
            } else {
                ensurePanelOnScreen()
            }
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

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "magpieOpenUrl" {
            guard let payload = message.body as? [String: Any],
                  let rawUrl = payload["url"] as? String,
                  let url = URL(string: rawUrl),
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https" else { return }
            NSWorkspace.shared.open(url)
            return
        }
        guard message.name == "magpieTheme",
              let payload = message.body as? [String: Any] else { return }
        let mode = payload["mode"] as? String
        if mode == "dark" {
            panel?.appearance = NSAppearance(named: .darkAqua)
        } else if mode == "light" {
            panel?.appearance = NSAppearance(named: .aqua)
        } else {
            panel?.appearance = nil
        }
        edgeView?.customBackground = colorFromHex(payload["surface"] as? String)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        displayLoadError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        displayLoadError(error)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, let bridge = bridgeURL else {
            decisionHandler(.cancel)
            return
        }
        let isLocalTarget = url.scheme == bridge.scheme && url.host == bridge.host && url.port == bridge.port &&
            url.user == nil && url.password == nil && url.path == bridge.path &&
            navigationAction.targetFrame?.isMainFrame == true
        if isLocalTarget {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated,
           let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func windowDidMove(_ notification: Notification) { savePanelFrame() }
    func windowDidResize(_ notification: Notification) { savePanelFrame() }

    func windowWillClose(_ notification: Notification) {
        savePanelFrame()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "magpieTheme")
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "magpieOpenUrl")
        NSApp.terminate(nil)
    }
}

let application = NSApplication.shared
private let delegate = PanelDelegate()
application.setActivationPolicy(.accessory)
application.delegate = delegate
application.run()
