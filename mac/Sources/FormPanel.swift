import SwiftUI

/// A window above the others that has the keyboard. macOS can refuse to put in front an app that the user has not opened,
/// but not this kind of panel.
///
/// It is transparent and keeps its size, and only the card inside grows. When a window grows, its content follows a moment
/// later, and the title jumps. Clicks on the transparent part reach what is behind.
final class FormPanel: NSPanel {
  static let width: CGFloat = 380

  /// For the shadow of the card.
  private static let margin: CGFloat = 40

  /// Of a form with a full list, which is centered. With warnings it can be higher, up to `highest`.
  private static let usualHeight: CGFloat = 350
  private static let highest: CGFloat = 560

  init(_ form: some View) {
    let size = NSSize(width: FormPanel.width + 2 * FormPanel.margin, height: FormPanel.highest + 2 * FormPanel.margin)
    super.init(
      contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)

    let content = NSHostingView(rootView: Card(form: form).padding(FormPanel.margin).frame(maxHeight: .infinity, alignment: .top))
    content.sizingOptions = []

    // Inside another view, because SwiftUI also sets the size of a window whose content is its own.
    let container = NSView(frame: NSRect(origin: .zero, size: size))
    content.frame = container.bounds
    container.addSubview(content)
    contentView = container

    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    isMovableByWindowBackground = true
    isReleasedWhenClosed = false
    level = .floating
    hidesOnDeactivate = false
    collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]

    center()
    setFrameOrigin(NSPoint(x: frame.minX, y: frame.minY - (FormPanel.highest - FormPanel.usualHeight) / 2))
  }

  /// A window without a title bar refuses the keyboard by itself.
  override var canBecomeKey: Bool { true }

  /// SwiftUI ignores a request for the focus that comes before the window has the keyboard, as in `onAppear`.
  override func becomeKey() {
    super.becomeKey()
    if let field = contentView?.firstTextField, field.currentEditor() == nil { makeFirstResponder(field) }
  }
}

extension NSView {
  fileprivate var firstTextField: NSTextField? {
    (self as? NSTextField) ?? subviews.lazy.compactMap(\.firstTextField).first
  }
}

private struct Card<Form: View>: View {
  let form: Form

  private let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)

  var body: some View {
    form
      .fixedSize(horizontal: false, vertical: true)
      .background {
        shape.fill(Color(nsColor: .windowBackgroundColor)).shadow(color: .black.opacity(0.35), radius: 18, y: 8)
      }
      .overlay { shape.strokeBorder(.primary.opacity(0.15)).allowsHitTesting(false) }
  }
}
