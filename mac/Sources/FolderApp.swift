import AppKit

/// An app that can open the folder of a job.
struct FolderApp: Identifiable {
  /// By name and not asked to macOS: its list for a folder has apps such as Books, and lacks the editors of JetBrains.
  private static let known = [
    "com.apple.finder",
    "com.todesktop.230313mzl4w4u92",  // Cursor
    "com.microsoft.VSCode",
    "com.microsoft.VSCodeInsiders",
    "com.vscodium",
    "com.exafunction.windsurf",
    "com.google.antigravity",
    "dev.zed.Zed",
    "dev.zed.Zed-Preview",
    "com.sublimetext.4",
    "com.panic.Nova",
    "com.jetbrains.intellij",
    "com.jetbrains.intellij.ce",
    "com.jetbrains.WebStorm",
    "com.jetbrains.PhpStorm",
    "com.jetbrains.pycharm",
    "com.jetbrains.pycharm.ce",
    "com.jetbrains.goland",
    "com.jetbrains.rubymine",
    "com.jetbrains.CLion",
    "com.jetbrains.rider",
    "com.jetbrains.rustrover",
    "com.apple.dt.Xcode",
  ]

  /// The Finder, then the editors that this Mac has.
  static var installed: [FolderApp] {
    known.compactMap { id in
      NSWorkspace.shared.urlForApplication(withBundleIdentifier: id).map { FolderApp(id: id, app: $0) }
    }
  }

  let id: String
  private let app: URL

  var name: String { app.deletingPathExtension().lastPathComponent }

  var icon: NSImage {
    let icon = NSWorkspace.shared.icon(forFile: app.path)
    icon.size = NSSize(width: 16, height: 16)

    return icon
  }

  @MainActor func open(_ folder: String) {
    NSWorkspace.shared.open([URL(fileURLWithPath: folder)], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
  }
}
