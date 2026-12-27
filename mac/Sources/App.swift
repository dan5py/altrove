// The icon in the menu bar of a Mac: shows the stations, ends their jobs, and shows the notifications of the background
// sync. The work is of the `altrove` command, which goes on without it.
import SwiftUI

@main
enum Main {
  @MainActor static func main() {
    if let question = BranchQuestion.asked { BranchWindow.run(question) } else { AltroveApp.main() }
  }
}

struct AltroveApp: App {
  @NSApplicationDelegateAdaptor(Notifier.self) private var notifier
  @StateObject private var stations = Stations()

  var body: some Scene {
    MenuBarExtra {
      Panel(stations: stations)
    } label: {
      Image(nsImage: .mark(isFull: stations.all.contains(where: \.hasJob), signal: stations.signal))
        .accessibilityLabel(["Altrove", stations.signal?.rawValue].compactMap(\.self).joined(separator: ", "))
    }
    .menuBarExtraStyle(.window)
  }
}

@MainActor func openT3() {
  guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.t3tools.t3code") else { return }
  NSWorkspace.shared.openApplication(at: app, configuration: .init())
}
