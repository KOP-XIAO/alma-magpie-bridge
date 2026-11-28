import AppKit

private final class MenuPicker: NSObject {
    private(set) var selection: String?
    private let floatingOpen: Bool
    private let bridgeOffline: Bool
    private let serviceEnabled: Bool

    init(arguments: [String]) {
        self.floatingOpen = arguments.contains("--floating-open")
        self.bridgeOffline = arguments.contains("--bridge-offline")
        self.serviceEnabled = arguments.contains("--service-enabled")
    }

    @objc private func choose(_ sender: NSMenuItem) {
        selection = sender.representedObject as? String
    }

    private func makeItem(title: String, symbol: String, value: String, checked: Bool = false) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: #selector(choose(_:)), keyEquivalent: "")
        item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 16, weight: .regular))
        // macOS 27 hides menu images by default. Use its public image-visibility
        // property through KVC so the helper also builds with earlier SDKs.
        if item.responds(to: NSSelectorFromString("setPreferredImageVisibility:")) {
            item.setValue(1, forKey: "preferredImageVisibility") // NSMenuItem.ImageVisibility.visible
        }
        if checked { item.state = .on }
        item.representedObject = value
        item.target = self
        return item
    }

    func present() throws {
        let pointer = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(pointer) }) ?? NSScreen.main else {
            throw NSError(domain: "Magpie", code: 1, userInfo: [NSLocalizedDescriptionKey: "The Magpie menu needs a macOS desktop session."])
        }
        let menu = NSMenu(title: "Alma Magpie Bridge")
        menu.autoenablesItems = false
        menu.minimumWidth = 220
        menu.font = .menuFont(ofSize: 14)

        menu.addItem(makeItem(title: "Sidebar", symbol: "sidebar.right", value: "sidebar"))
        menu.addItem(makeItem(title: "Floating Window", symbol: "pip", value: "floating", checked: floatingOpen))
        if floatingOpen {
            menu.addItem(makeItem(title: "Close Floating Window", symbol: "xmark.circle", value: "close-floating"))
        }
        menu.addItem(makeItem(title: "Demo Window", symbol: "play.rectangle", value: "demo-floating"))
        menu.addItem(.separator())

        menu.addItem(makeItem(title: "Keep Running Without Alma", symbol: "bolt.horizontal.circle", value: "toggle-service", checked: serviceEnabled))
        if bridgeOffline {
            menu.addItem(makeItem(title: "Start Bridge Service", symbol: "arrow.clockwise.circle", value: "start-bridge"))
        }
        menu.addItem(makeItem(title: "Check for Updates", symbol: "arrow.down.circle", value: "check-updates"))
        menu.addItem(makeItem(title: "Sync herdr-magpie Mod", symbol: "arrow.triangle.2.circlepath", value: "sync-mod"))
        menu.addItem(makeItem(title: "View Bridge Logs", symbol: "doc.text", value: "open-logs"))

        // popUp interprets this point as the menu's upper corner in screen coordinates.
        let visible = screen.visibleFrame
        let size = menu.size
        let left = min(max(pointer.x, visible.minX), visible.maxX - size.width)
        let top = min(pointer.y + size.height + 4, visible.maxY)
        menu.popUp(positioning: nil, at: NSPoint(x: left, y: top), in: nil)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.finishLaunching()
private let picker = MenuPicker(arguments: CommandLine.arguments)
do {
    try picker.present()
    if let choice = picker.selection { print(choice) }
} catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    exit(1)
}
