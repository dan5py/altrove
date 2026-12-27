import AppKit

extension NSImage {
  /// The rock of `Altrove.icon`, full while a station has a job. What needs the user is next to its top.
  static func mark(isFull: Bool, signal: Signal?) -> NSImage {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
      // Opaque, or the border would show where it lies over the filling.
      NSColor.labelColor.withAlphaComponent(1).set()

      let rock = NSBezierPath.rock
      rock.stroke()
      if isFull { rock.fill() }

      if let signal {
        signal.color.setFill()
        signal.shape.fill()
      }

      return true
    }

    // macOS gives its own color to a template, so one with a signal has to follow the menu bar by itself: it is drawn
    // again each time, because the bar can go from light to dark with the wallpaper.
    image.isTemplate = signal == nil
    image.cacheMode = .never

    return image
  }
}

extension Signal {
  fileprivate var color: NSColor {
    switch self {
    case .syncStopped, .problem: .systemOrange
    case .request: .systemBlue
    case .yourTurn: .systemGreen
    }
  }

  /// Each has its own, for who cannot tell the colors apart.
  fileprivate var shape: NSBezierPath {
    switch self {
    case .syncStopped: .pause
    case .problem: .exclamationMark
    case .request: .bubble
    case .yourTurn: NSBezierPath(ovalIn: NSRect(x: 12.5, y: 1, width: 5, height: 5))
    }
  }
}

extension NSBezierPath {
  fileprivate static var rock: NSBezierPath {
    let path = NSBezierPath()
    path.move(to: NSPoint(x: 1.75, y: 14.75))
    path.line(to: NSPoint(x: 4, y: 9.25))
    path.line(to: NSPoint(x: 5.75, y: 7.5))
    path.line(to: NSPoint(x: 7.5, y: 3.25))
    path.line(to: NSPoint(x: 9.75, y: 3.25))
    path.line(to: NSPoint(x: 11.5, y: 6.75))
    path.line(to: NSPoint(x: 13.75, y: 8.25))
    path.line(to: NSPoint(x: 16.25, y: 14.75))
    path.line(to: NSPoint(x: 12.75, y: 14.75))
    path.line(to: NSPoint(x: 12, y: 11.25))
    path.curve(to: NSPoint(x: 9, y: 9), controlPoint: NSPoint(x: 11.4, y: 9))
    path.curve(to: NSPoint(x: 6, y: 11.25), controlPoint: NSPoint(x: 6.6, y: 9))
    path.line(to: NSPoint(x: 5.25, y: 14.75))
    path.close()
    path.lineWidth = 1.5
    path.lineJoinStyle = .round

    return path
  }

  fileprivate static var pause: NSBezierPath {
    let path = NSBezierPath()
    for x in [12.5, 15.6] {
      path.appendRoundedRect(NSRect(x: x, y: 0.75, width: 1.9, height: 5), xRadius: 0.6, yRadius: 0.6)
    }

    return path
  }

  fileprivate static var exclamationMark: NSBezierPath {
    let path = NSBezierPath(roundedRect: NSRect(x: 14.2, y: 0.25, width: 2, height: 4.2), xRadius: 1, yRadius: 1)
    path.appendOval(in: NSRect(x: 14.15, y: 4.95, width: 2.1, height: 2.1))

    return path
  }

  fileprivate static var bubble: NSBezierPath {
    let path = NSBezierPath(roundedRect: NSRect(x: 11.5, y: 0.5, width: 6.5, height: 4.5), xRadius: 1.4, yRadius: 1.4)
    path.move(to: NSPoint(x: 14.4, y: 4.75))
    path.line(to: NSPoint(x: 16.6, y: 4.75))
    path.line(to: NSPoint(x: 16.4, y: 6.8))
    path.close()

    return path
  }
}
