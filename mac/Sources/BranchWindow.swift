import SwiftUI

/// Asks for the branch of a job that starts from T3 Code. `cli/desktop.ts` runs it as a program of its own, with the
/// question in the environment, and reads the branch from the output. Without one, the user has canceled.
@MainActor enum BranchWindow {
  static func run(_ question: BranchQuestion) {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.mainMenu = editMenu()

    let form = BranchForm(question: question, isFromT3: true, cancel: { app.terminate(nil) }, start: answer) {
      FolderName(folder: question.folder)
    }
    FormPanel(form).makeKeyAndOrderFront(nil)

    app.run()
  }

  private static func answer(_ answer: BranchAnswer) {
    if let text = try? JSONEncoder().encode(answer) { print(String(decoding: text, as: UTF8.self)) }
    NSApp.terminate(nil)
  }

  /// Without a menu that has them, the shortcuts such as Command-V do nothing.
  private static func editMenu() -> NSMenu {
    let edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

    let bar = NSMenu()
    bar.addItem(NSMenuItem())
    bar.items[0].submenu = edit

    return bar
  }
}

struct BranchQuestion: Decodable, Hashable {
  struct Refused: Decodable, Hashable {
    let branch: String
    let base: String?
    let why: String
  }

  let station: String
  let folder: String
  var base: String
  var bases: [String]
  var branches: [String]
  var group: String?
  var refused: Refused?

  static let asked = ProcessInfo.processInfo.environment["ALTROVE_ASK_BRANCH"].flatMap {
    try? JSONDecoder().decode(BranchQuestion.self, from: Data($0.utf8))
  }
}
