import AppKit

private final class MenuPicker: NSObject {
    private(set) var selection: String?

    @objc private func choose(_ sender: NSMenuItem) {
        selection = sender.representedObject as? String
    }

    func present() throws {
        let pointer = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(pointer) }) ?? NSScreen.main else {
            throw NSError(domain: "Magpie", code: 1, userInfo: [NSLocalizedDescriptionKey: "The Magpie menu needs a macOS desktop session."])
        }
        let menu = NSMenu(title: "Magpie")
        menu.autoenablesItems = false
        menu.minimumWidth = 184
        menu.font = .menuFont(ofSize: 14)
        for (title, symbol, value) in [("Sidebar", "sidebar.right", "sidebar"), ("Floating Window", "pip", "floating")] {
            let item = NSMenuItem(title: title, action: #selector(choose(_:)), keyEquivalent: "")
            item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
                .withSymbolConfiguration(.init(pointSize: 16, weight: .regular))
            // macOS 27 hides menu images by default. Use its public image-visibility
            // property through KVC so the helper also builds with earlier SDKs.
            if item.responds(to: NSSelectorFromString("setPreferredImageVisibility:")) {
                item.setValue(1, forKey: "preferredImageVisibility") // NSMenuItem.ImageVisibility.visible
            }
            item.representedObject = value
            item.target = self
            menu.addItem(item)
        }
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
private let picker = MenuPicker()
do {
    try picker.present()
    if let choice = picker.selection { print(choice) }
} catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    exit(1)
}
