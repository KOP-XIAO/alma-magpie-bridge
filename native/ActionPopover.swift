import AppKit
import Foundation

// MARK: - Input Schema

struct PopoverColors: Decodable {
  let background: String?
  let border: String?
  let foreground: String?
  let muted: String?
  let primary: String?
  let hover: String?
  let selected: String?
}

struct PopoverItem: Decodable {
  let kind: String?
  let title: String?
  let subtitle: String?
  let symbol: String?
  let value: String?
  let checked: Bool?

  var isSeparator: Bool {
    kind == "separator"
  }
}

struct PopoverPayload: Decodable {
  let appearance: String?
  let fontSize: Double?
  let colors: PopoverColors?
  let items: [PopoverItem]
}

// MARK: - Theme & Palette

struct PopoverPalette {
  let isDark: Bool
  let background: NSColor
  let border: NSColor
  let foreground: NSColor
  let muted: NSColor
  let primary: NSColor
  let hover: NSColor
  let selected: NSColor
  let separator: NSColor

  static func resolve(appearance: String?, overrides: PopoverColors?) -> PopoverPalette {
    let dark = resolveIsDark(appearance)

    // Defaults mirror Alma's renderer tokens in connected CSS (:root / .dark)
    var background = dark ? nsColor(hex: "#21252b")! : nsColor(hex: "#eef2f6")!
    var border = dark ? nsColor(hex: "#3e4451")! : nsColor(hex: "#e2e8f0")!
    var foreground = dark ? nsColor(hex: "#dcdfe4")! : nsColor(hex: "#1a1a1a")!
    var muted = dark ? nsColor(hex: "#8b92a4")! : nsColor(hex: "#64748b")!
    var primary = dark ? nsColor(hex: "#61afef")! : nsColor(hex: "#7299a0")!

    if let hex = overrides?.background, let parsed = parseColor(hex) { background = parsed }
    if let hex = overrides?.border, let parsed = parseColor(hex) { border = parsed }
    if let hex = overrides?.foreground, let parsed = parseColor(hex) { foreground = parsed }
    if let hex = overrides?.muted, let parsed = parseColor(hex) { muted = parsed }
    if let hex = overrides?.primary, let parsed = parseColor(hex) { primary = parsed }

    let hoverAlpha: CGFloat = dark ? 0.25 : 0.15
    let selectedAlpha: CGFloat = dark ? 0.11 : 0.08

    var hover = primary.withAlphaComponent(hoverAlpha)
    var selected = primary.withAlphaComponent(selectedAlpha)

    if let hex = overrides?.hover, let parsed = parseColor(hex) { hover = parsed }
    if let hex = overrides?.selected, let parsed = parseColor(hex) { selected = parsed }

    let separator = border.withAlphaComponent(dark ? 0.85 : 0.80)

    return PopoverPalette(
      isDark: dark,
      background: background,
      border: border,
      foreground: foreground,
      muted: muted,
      primary: primary,
      hover: hover,
      selected: selected,
      separator: separator
    )
  }

  private static func resolveIsDark(_ appearance: String?) -> Bool {
    switch appearance?.lowercased() {
    case "dark":
      return true
    case "light":
      return false
    default:
      if let appMatch = NSApp?.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) {
        return appMatch == .darkAqua
      }
      let style = UserDefaults.standard.string(forKey: "AppleInterfaceStyle")
      return style?.lowercased() == "dark"
    }
  }
}

private func parseColor(_ raw: String) -> NSColor? {
  let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  if trimmed.hasPrefix("#") {
    return nsColor(hex: trimmed)
  }
  let lower = trimmed.lowercased()
  if lower.hasPrefix("rgba(") || lower.hasPrefix("rgb("), lower.hasSuffix(")") {
    let inner = lower
      .replacingOccurrences(of: "rgba(", with: "")
      .replacingOccurrences(of: "rgb(", with: "")
      .dropLast()
    let parts = inner.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
    if parts.count == 3 || parts.count == 4,
       let r = Double(parts[0]),
       let g = Double(parts[1]),
       let b = Double(parts[2]) {
      let a = parts.count == 4 ? (Double(parts[3]) ?? 1.0) : 1.0
      return NSColor(
        srgbRed: CGFloat(max(0, min(255, r)) / 255.0),
        green: CGFloat(max(0, min(255, g)) / 255.0),
        blue: CGFloat(max(0, min(255, b)) / 255.0),
        alpha: CGFloat(max(0, min(1, a)))
      )
    }
  }
  return nil
}

private func nsColor(hex: String) -> NSColor? {
  var hexStr = hex.trimmingCharacters(in: .whitespacesAndNewlines)
  if hexStr.hasPrefix("#") {
    hexStr.removeFirst()
  }
  if hexStr.count == 3 || hexStr.count == 4 {
    hexStr = hexStr.map { "\($0)\($0)" }.joined()
  }
  guard hexStr.count == 6 || hexStr.count == 8, let value = UInt64(hexStr, radix: 16) else {
    return nil
  }
  if hexStr.count == 6 {
    let r = CGFloat((value >> 16) & 0xff) / 255.0
    let g = CGFloat((value >> 8) & 0xff) / 255.0
    let b = CGFloat(value & 0xff) / 255.0
    return NSColor(srgbRed: r, green: g, blue: b, alpha: 1.0)
  } else {
    let r = CGFloat((value >> 24) & 0xff) / 255.0
    let g = CGFloat((value >> 16) & 0xff) / 255.0
    let b = CGFloat((value >> 8) & 0xff) / 255.0
    let a = CGFloat(value & 0xff) / 255.0
    return NSColor(srgbRed: r, green: g, blue: b, alpha: a)
  }
}

// MARK: - Layout Metrics

struct PopoverMetrics {
  let fontSize: CGFloat
  let labelFont: NSFont
  let labelMediumFont: NSFont
  let subtitleFont: NSFont
  let cardPadding: CGFloat = 5
  let cardRadius: CGFloat = 8
  let rowRadius: CGFloat = 5
  let rowHeight: CGFloat = 28
  let rowGap: CGFloat = 2
  let separatorHeight: CGFloat = 9
  let rowInsetX: CGFloat = 8
  let iconWidth: CGFloat = 15
  let iconGap: CGFloat = 8
  let checkWidth: CGFloat = 14
  let checkGap: CGFloat = 6
  let subtitleGap: CGFloat = 14
  let cardSize: NSSize
  let rowFrames: [NSRect]

  init(items: [PopoverItem], fontSize: Double?) {
    let clamped = CGFloat(min(max(fontSize ?? 13.0, 11.0), 16.0))
    let regularFont = NSFont.systemFont(ofSize: clamped - 0.5, weight: .regular)
    let mediumFont = NSFont.systemFont(ofSize: clamped - 0.5, weight: .medium)
    let subFont = NSFont.monospacedDigitSystemFont(ofSize: max(10.5, clamped - 2.0), weight: .regular)
    self.fontSize = clamped
    self.labelFont = regularFont
    self.labelMediumFont = mediumFont
    self.subtitleFont = subFont

    let hasAnyIcon = items.contains { !($0.isSeparator) && !($0.symbol ?? "").isEmpty }
    let hasAnyCheck = items.contains { !($0.isSeparator) && ($0.checked == true) }

    var maxContentWidth: CGFloat = 180
    for item in items where !item.isSeparator {
      let titleStr = (item.title ?? "") as NSString
      let font = (item.checked == true) ? mediumFont : regularFont
      let titleW = ceil(titleStr.size(withAttributes: [.font: font]).width)
      var subW: CGFloat = 0
      if let sub = item.subtitle, !sub.isEmpty {
        subW = subtitleGap + ceil((sub as NSString).size(withAttributes: [.font: subFont]).width)
      }
      let iconPart: CGFloat = hasAnyIcon ? (iconWidth + iconGap) : 0
      let checkPart: CGFloat = hasAnyCheck ? (checkGap + checkWidth + 8) : 4
      let rowW = rowInsetX * 2 + iconPart + titleW + subW + checkPart
      maxContentWidth = max(maxContentWidth, rowW)
    }

    let totalWidth = min(max(ceil(maxContentWidth + cardPadding * 2), 248), 320)

    var y = cardPadding
    var rects: [NSRect] = []
    for (idx, item) in items.enumerated() {
      let h = item.isSeparator ? separatorHeight : rowHeight
      let rect = NSRect(x: cardPadding, y: y, width: totalWidth - cardPadding * 2, height: h)
      rects.append(rect)
      y += h
      if idx < items.count - 1 && !item.isSeparator && !items[idx + 1].isSeparator {
        y += rowGap
      }
    }
    y += cardPadding

    self.rowFrames = rects
    self.cardSize = NSSize(width: totalWidth, height: y)
  }
}

// MARK: - Popover Content View

final class PopoverContentView: NSView {
  private let payload: PopoverPayload
  private let palette: PopoverPalette
  private let metrics: PopoverMetrics
  private let onConfirm: (String) -> Void
  private let onCancel: () -> Void
  private var trackingArea: NSTrackingArea?

  var hoveredIndex: Int? {
    didSet {
      if hoveredIndex != oldValue {
        needsDisplay = true
      }
    }
  }

  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  init(
    payload: PopoverPayload,
    palette: PopoverPalette,
    metrics: PopoverMetrics,
    initialHoverIndex: Int? = nil,
    onConfirm: @escaping (String) -> Void,
    onCancel: @escaping () -> Void
  ) {
    self.payload = payload
    self.palette = palette
    self.metrics = metrics
    self.onConfirm = onConfirm
    self.onCancel = onCancel
    super.init(frame: NSRect(origin: .zero, size: metrics.cardSize))

    if let idx = initialHoverIndex, idx >= 0, idx < payload.items.count, !payload.items[idx].isSeparator {
      self.hoveredIndex = idx
    }
    self.appearance = NSAppearance(named: palette.isDark ? .darkAqua : .aqua)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let existing = trackingArea {
      removeTrackingArea(existing)
    }
    let area = NSTrackingArea(
      rect: bounds,
      options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect],
      owner: self,
      userInfo: nil
    )
    addTrackingArea(area)
    trackingArea = area
  }

  override func draw(_ dirtyRect: NSRect) {
    let cardRect = bounds.insetBy(dx: 0.5, dy: 0.5)
    let cardPath = NSBezierPath(
      roundedRect: cardRect,
      xRadius: metrics.cardRadius,
      yRadius: metrics.cardRadius
    )
    palette.background.setFill()
    cardPath.fill()

    palette.border.setStroke()
    cardPath.lineWidth = 1.0
    cardPath.stroke()

    let hasAnyIcon = payload.items.contains { !$0.isSeparator && !($0.symbol ?? "").isEmpty }
    let hasAnyCheck = payload.items.contains { !$0.isSeparator && ($0.checked == true) }

    for (index, item) in payload.items.enumerated() {
      let rowRect = metrics.rowFrames[index]
      if item.isSeparator {
        drawSeparator(in: rowRect)
      } else {
        drawActionRow(
          item: item,
          in: rowRect,
          isHovered: hoveredIndex == index,
          hasAnyIcon: hasAnyIcon,
          hasAnyCheck: hasAnyCheck
        )
      }
    }
  }

  private func drawSeparator(in rect: NSRect) {
    let lineY = floor(rect.midY) + 0.5
    let path = NSBezierPath()
    path.move(to: NSPoint(x: rect.minX + 6, y: lineY))
    path.line(to: NSPoint(x: rect.maxX - 6, y: lineY))
    palette.separator.setStroke()
    path.lineWidth = 1.0
    path.stroke()
  }

  private func drawActionRow(
    item: PopoverItem,
    in rowRect: NSRect,
    isHovered: Bool,
    hasAnyIcon: Bool,
    hasAnyCheck: Bool
  ) {
    let isChecked = item.checked == true

    // Fill: subtle Alma primary/alpha highlight matching SelectItem data-highlighted / active toggle
    if isHovered {
      let fillColor = isChecked
        ? palette.hover.withAlphaComponent(min(0.32, palette.hover.alphaComponent + 0.05))
        : palette.hover
      fillColor.setFill()
      NSBezierPath(roundedRect: rowRect, xRadius: metrics.rowRadius, yRadius: metrics.rowRadius).fill()
    } else if isChecked {
      palette.selected.setFill()
      NSBezierPath(roundedRect: rowRect, xRadius: metrics.rowRadius, yRadius: metrics.rowRadius).fill()
    }

    var cursorX = rowRect.minX + metrics.rowInsetX

    // Leading SF Symbol
    if hasAnyIcon {
      if let symbolName = item.symbol, !symbolName.isEmpty,
         let baseImg = NSImage(systemSymbolName: symbolName, accessibilityDescription: item.title) {
        let weight: NSFont.Weight = isChecked ? .medium : .regular
        let symConfig = NSImage.SymbolConfiguration(pointSize: metrics.fontSize - 0.5, weight: weight)
        let img = baseImg.withSymbolConfiguration(symConfig) ?? baseImg
        let tint: NSColor = isChecked ? palette.primary : (isHovered ? palette.foreground : palette.muted)
        let tinted = tintImage(img, color: tint)
        let imgSize = img.size
        let drawOrigin = NSPoint(
          x: cursorX + (metrics.iconWidth - imgSize.width) * 0.5,
          y: rowRect.minY + (rowRect.height - imgSize.height) * 0.5
        )
        tinted.draw(in: NSRect(origin: drawOrigin, size: imgSize))
      }
      cursorX += metrics.iconWidth + metrics.iconGap
    }

    // Trailing checkmark + right-aligned subtitle layout
    var rightX = rowRect.maxX - metrics.rowInsetX
    if isChecked {
      if let checkImg = NSImage(systemSymbolName: "checkmark", accessibilityDescription: "Selected") {
        let symConfig = NSImage.SymbolConfiguration(pointSize: 10.5, weight: .semibold)
        let img = checkImg.withSymbolConfiguration(symConfig) ?? checkImg
        let tinted = tintImage(img, color: palette.primary)
        let imgSize = img.size
        let checkX = rightX - metrics.checkWidth + (metrics.checkWidth - imgSize.width) * 0.5
        let checkY = rowRect.minY + (rowRect.height - imgSize.height) * 0.5
        tinted.draw(in: NSRect(origin: NSPoint(x: checkX, y: checkY), size: imgSize))
      }
      rightX -= metrics.checkWidth + metrics.checkGap
    }

    var subtitleLimitX = rightX
    if let subtitle = item.subtitle, !subtitle.isEmpty {
      let subAttrs: [NSAttributedString.Key: Any] = [
        .font: metrics.subtitleFont,
        .foregroundColor: palette.muted,
      ]
      let subSize = (subtitle as NSString).size(withAttributes: subAttrs)
      let subX = rightX - ceil(subSize.width)
      let subY = rowRect.minY + (rowRect.height - subSize.height) * 0.5
      (subtitle as NSString).draw(at: NSPoint(x: subX, y: subY), withAttributes: subAttrs)
      subtitleLimitX = subX - 8
    }

    // Main title (truncated gracefully if needed)
    let titleFont = isChecked ? metrics.labelMediumFont : metrics.labelFont
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingTail
    let titleAttrs: [NSAttributedString.Key: Any] = [
      .font: titleFont,
      .foregroundColor: palette.foreground,
      .paragraphStyle: paragraph,
    ]
    let titleText = (item.title ?? "") as NSString
    let titleHeight = ceil(titleText.size(withAttributes: titleAttrs).height)
    let maxTitleWidth = max(40, subtitleLimitX - cursorX)
    let titleRect = NSRect(
      x: cursorX,
      y: rowRect.minY + (rowRect.height - titleHeight) * 0.5 - 0.5,
      width: maxTitleWidth,
      height: titleHeight + 1
    )
    titleText.draw(in: titleRect, withAttributes: titleAttrs)
  }

  private func tintImage(_ image: NSImage, color: NSColor) -> NSImage {
    let copy = image.copy() as! NSImage
    copy.isTemplate = false
    copy.lockFocus()
    color.set()
    NSRect(origin: .zero, size: copy.size).fill(using: .sourceAtop)
    copy.unlockFocus()
    return copy
  }

  // MARK: - Pointer & Keyboard Interaction

  private func actionableIndex(at point: NSPoint) -> Int? {
    for (idx, rect) in metrics.rowFrames.enumerated() where !payload.items[idx].isSeparator {
      if rect.contains(point) {
        return idx
      }
    }
    return nil
  }

  private func moveHighlight(step: Int) {
    let actionable = payload.items.enumerated().compactMap { $0.element.isSeparator ? nil : $0.offset }
    guard !actionable.isEmpty else { return }

    guard let current = hoveredIndex, let pos = actionable.firstIndex(of: current) else {
      hoveredIndex = step >= 0 ? actionable.first : actionable.last
      return
    }
    let nextPos = (pos + step + actionable.count) % actionable.count
    hoveredIndex = actionable[nextPos]
  }

  func handleKeyEvent(_ event: NSEvent) -> Bool {
    switch event.keyCode {
    case 126: // Up arrow
      moveHighlight(step: -1)
      return true
    case 125: // Down arrow
      moveHighlight(step: 1)
      return true
    case 115: // Home
      hoveredIndex = payload.items.firstIndex { !$0.isSeparator }
      return true
    case 119: // End
      hoveredIndex = payload.items.lastIndex { !$0.isSeparator }
      return true
    case 36, 76, 49: // Return, KP Enter, Space
      if let idx = hoveredIndex,
         idx >= 0,
         idx < payload.items.count,
         !payload.items[idx].isSeparator,
         let value = payload.items[idx].value,
         !value.isEmpty {
        onConfirm(value)
      }
      return true
    case 53: // Escape
      onCancel()
      return true
    default:
      return false
    }
  }

  override func mouseMoved(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    hoveredIndex = actionableIndex(at: pt)
  }

  override func mouseExited(with event: NSEvent) {
    hoveredIndex = nil
  }

  override func mouseDown(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    hoveredIndex = actionableIndex(at: pt)
  }

  override func mouseUp(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    if let idx = actionableIndex(at: pt),
       let value = payload.items[idx].value,
       !value.isEmpty {
      onConfirm(value)
    }
  }
}

// MARK: - Floating Non-Activating Popover Panel

final class PopoverPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

final class PopoverController: NSObject, NSWindowDelegate {
  private let payload: PopoverPayload
  private let palette: PopoverPalette
  private let metrics: PopoverMetrics
  private let panel: PopoverPanel
  private let contentView: PopoverContentView
  private var localMonitor: Any?
  private var globalMonitor: Any?
  private var workspaceObserver: NSObjectProtocol?
  private let dismissGraceSeconds: TimeInterval = 0.22
  private var shownAt = Date()
  private var finished = false
  private var selectedValue: String?

  init(payload: PopoverPayload, palette: PopoverPalette, metrics: PopoverMetrics) {
    self.payload = payload
    self.palette = palette
    self.metrics = metrics

    let mouse = NSEvent.mouseLocation
    let targetScreen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main ?? NSScreen.screens.first
    let visible = targetScreen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)

    let w = metrics.cardSize.width
    let h = metrics.cardSize.height

    var originX = round(mouse.x - w * 0.5)
    originX = max(visible.minX + 8, min(originX, visible.maxX - w - 8))

    // Alma's Magpie button sits on the bottom bar; anchor 10pt above the cursor and flip downward if near top edge.
    var originY = round(mouse.y + 10)
    if originY + h > visible.maxY - 8 {
      originY = round(mouse.y - h - 10)
    }
    originY = max(visible.minY + 8, min(originY, visible.maxY - h - 8))

    self.panel = PopoverPanel(
      contentRect: NSRect(x: originX, y: originY, width: w, height: h),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )

    var confirmAction: ((String) -> Void)?
    var cancelAction: (() -> Void)?

    self.contentView = PopoverContentView(
      payload: payload,
      palette: palette,
      metrics: metrics,
      onConfirm: { value in confirmAction?(value) },
      onCancel: { cancelAction?() }
    )

    super.init()

    confirmAction = { [weak self] value in self?.finish(with: value) }
    cancelAction = { [weak self] in self?.finish(with: nil) }

    panel.delegate = self
    panel.isFloatingPanel = true
    panel.becomesKeyOnlyIfNeeded = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.hidesOnDeactivate = false
    panel.level = .popUpMenu
    panel.collectionBehavior = [.transient, .moveToActiveSpace, .fullScreenAuxiliary]
    panel.appearance = NSAppearance(named: palette.isDark ? .darkAqua : .aqua)
    panel.acceptsMouseMovedEvents = true
    panel.contentView = contentView
  }

  func run() -> String? {
    shownAt = Date()
    panel.orderFrontRegardless()
    panel.makeKey()
    panel.makeFirstResponder(contentView)

    localMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown]) { [weak self] event in
      guard let self else { return event }
      if event.type == .keyDown && self.contentView.handleKeyEvent(event) {
        return nil
      }
      if (event.type == .leftMouseDown || event.type == .rightMouseDown) && event.window !== self.panel {
        self.finish(with: nil)
        return nil
      }
      return event
    }

    globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) { [weak self] _ in
      guard let self else { return }
      // Ignore residual synthetic clicks immediately on open
      if Date().timeIntervalSince(self.shownAt) < self.dismissGraceSeconds { return }
      if !NSMouseInRect(NSEvent.mouseLocation, self.panel.frame, false) {
        self.finish(with: nil)
      }
    }

    workspaceObserver = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      guard let self else { return }
      if Date().timeIntervalSince(self.shownAt) < self.dismissGraceSeconds { return }
      self.finish(with: nil)
    }

    NSApp.run()
    cleanup()
    return selectedValue
  }

  func windowDidResignKey(_ notification: Notification) {
    if Date().timeIntervalSince(shownAt) < dismissGraceSeconds { return }
    finish(with: nil)
  }

  private func finish(with value: String?) {
    guard !finished else { return }
    finished = true
    selectedValue = value
    panel.orderOut(nil)
    NSApp.stop(nil)
    // Post a synthetic no-op event so NSApp.run() returns immediately
    let event = NSEvent.otherEvent(
      with: .applicationDefined,
      location: .zero,
      modifierFlags: [],
      timestamp: 0,
      windowNumber: 0,
      context: nil,
      subtype: 0,
      data1: 0,
      data2: 0
    )
    if let event {
      NSApp.postEvent(event, atStart: true)
    }
  }

  private func cleanup() {
    if let localMonitor {
      NSEvent.removeMonitor(localMonitor)
      self.localMonitor = nil
    }
    if let globalMonitor {
      NSEvent.removeMonitor(globalMonitor)
      self.globalMonitor = nil
    }
    if let workspaceObserver {
      NSWorkspace.shared.notificationCenter.removeObserver(workspaceObserver)
      self.workspaceObserver = nil
    }
  }
}

// MARK: - Offscreen Snapshot Renderer

private final class SnapshotCanvasView: NSView {
  private let cardView: PopoverContentView
  private let palette: PopoverPalette
  private let cardRadius: CGFloat
  private let margin: CGFloat

  override var isFlipped: Bool { true }

  init(cardView: PopoverContentView, palette: PopoverPalette, cardRadius: CGFloat, margin: CGFloat = 14) {
    self.cardView = cardView
    self.palette = palette
    self.cardRadius = cardRadius
    self.margin = margin
    let totalSize = NSSize(
      width: cardView.frame.width + margin * 2,
      height: cardView.frame.height + margin * 2
    )
    super.init(frame: NSRect(origin: .zero, size: totalSize))
    cardView.frame.origin = NSPoint(x: margin, y: margin)
    addSubview(cardView)
    self.appearance = NSAppearance(named: palette.isDark ? .darkAqua : .aqua)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let ctx = NSGraphicsContext.current?.cgContext else { return }
    ctx.saveGState()
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(palette.isDark ? 0.45 : 0.16)
    shadow.shadowBlurRadius = 10
    shadow.shadowOffset = NSSize(width: 0, height: -3)
    shadow.set()

    let shadowRect = NSRect(origin: NSPoint(x: margin, y: margin), size: cardView.frame.size)
    palette.background.setFill()
    NSBezierPath(roundedRect: shadowRect, xRadius: cardRadius, yRadius: cardRadius).fill()
    ctx.restoreGState()
  }
}

private func renderSnapshot(
  payload: PopoverPayload,
  palette: PopoverPalette,
  metrics: PopoverMetrics,
  hoverIndex: Int?,
  outputPath: String
) throws {
  let cardView = PopoverContentView(
    payload: payload,
    palette: palette,
    metrics: metrics,
    initialHoverIndex: hoverIndex,
    onConfirm: { _ in },
    onCancel: {}
  )
  let canvas = SnapshotCanvasView(cardView: cardView, palette: palette, cardRadius: metrics.cardRadius)
  let size = canvas.bounds.size
  let scale: CGFloat = 2.0

  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: Int(ceil(size.width * scale)),
    pixelsHigh: Int(ceil(size.height * scale)),
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
  ) else {
    throw NSError(domain: "ActionPopover", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to allocate bitmap"])
  }
  rep.size = size

  guard let context = NSGraphicsContext(bitmapImageRep: rep) else {
    throw NSError(domain: "ActionPopover", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to create graphics context"])
  }
  let targetAppearance = NSAppearance(named: palette.isDark ? .darkAqua : .aqua) ?? NSAppearance.currentDrawing()
  targetAppearance.performAsCurrentDrawingAppearance {
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    canvas.displayIgnoringOpacity(canvas.bounds, in: context)
    NSGraphicsContext.restoreGraphicsState()
  }

  guard let png = rep.representation(using: .png, properties: [:]) else {
    throw NSError(domain: "ActionPopover", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to encode PNG"])
  }
  let outURL = URL(fileURLWithPath: outputPath)
  try FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try png.write(to: outURL)
}

// MARK: - CLI Entrypoint

struct CliOptions {
  var snapshotPath: String?
  var hoverIndex: Int?
}

func parseCliOptions() -> CliOptions {
  var opts = CliOptions()
  let args = CommandLine.arguments
  var i = 1
  while i < args.count {
    switch args[i] {
    case "--snapshot":
      if i + 1 < args.count {
        opts.snapshotPath = args[i + 1]
        i += 1
      }
    case "--hover-index":
      if i + 1 < args.count {
        opts.hoverIndex = Int(args[i + 1])
        i += 1
      }
    default:
      break
    }
    i += 1
  }
  return opts
}

private var signalSources: [DispatchSourceSignal] = []

private func installTerminationSignals() {
  signal(SIGTERM, SIG_IGN)
  signal(SIGINT, SIG_IGN)
  let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
  term.setEventHandler { NSApp.stop(nil); exit(0) }
  term.resume()
  let intr = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
  intr.setEventHandler { NSApp.stop(nil); exit(0) }
  intr.resume()
  signalSources.append(contentsOf: [term, intr])
}

let cli = parseCliOptions()
let stdinData = FileHandle.standardInput.readDataToEndOfFile()
guard !stdinData.isEmpty else {
  fputs("ActionPopover: empty stdin payload\n", stderr)
  exit(1)
}

let payload: PopoverPayload
do {
  payload = try JSONDecoder().decode(PopoverPayload.self, from: stdinData)
} catch {
  fputs("ActionPopover: invalid JSON payload: \(error)\n", stderr)
  exit(1)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let palette = PopoverPalette.resolve(appearance: payload.appearance, overrides: payload.colors)
let metrics = PopoverMetrics(items: payload.items, fontSize: payload.fontSize)

if let snapshotPath = cli.snapshotPath {
  do {
    try renderSnapshot(
      payload: payload,
      palette: palette,
      metrics: metrics,
      hoverIndex: cli.hoverIndex,
      outputPath: snapshotPath
    )
    exit(0)
  } catch {
    fputs("ActionPopover: snapshot failed: \(error)\n", stderr)
    exit(1)
  }
}

installTerminationSignals()
let controller = PopoverController(payload: payload, palette: palette, metrics: metrics)
if let value = controller.run(), !value.isEmpty {
  print(value)
  fflush(stdout)
}
