import AppKit
import UserNotifications

/// Shows what `cli/desktop.ts` leaves in a folder, one file for each.
@MainActor final class Notifier: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  private struct Notice: Decodable {
    let title: String
    let text: String
    let station: String
    let folder: String?
  }

  private let center = UNUserNotificationCenter.current()

  func applicationDidFinishLaunching(_: Notification) {
    center.delegate = self
    try? FileManager.default.createDirectory(at: Files.notices, withIntermediateDirectories: true)
    try? Data(Bundle.main.bundlePath.utf8).write(to: Files.app, options: .atomic)

    Task {
      let isAllowed = (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
      NSLog("notifications allowed: \(isAllowed)")
      Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in Task { @MainActor in self.showNew() } }
    }
  }

  private func showNew() {
    let files = (try? FileManager.default.contentsOfDirectory(at: Files.notices, includingPropertiesForKeys: nil)) ?? []

    for file in files.filter({ $0.pathExtension == "json" }).sorted(by: { $0.path < $1.path }) {
      let notice = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Notice.self, from: $0) }
      try? FileManager.default.removeItem(at: file)
      if let notice { show(notice) }
    }
  }

  private func show(_ notice: Notice) {
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.text
    if let folder = notice.folder { content.userInfo = ["folder": folder] }

    // The same name for all the news of a station: the last one takes the place of the one before.
    center.add(UNNotificationRequest(identifier: notice.station, content: content, trigger: nil))
  }

  nonisolated func userNotificationCenter(
    _: UNUserNotificationCenter, willPresent _: UNNotification
  ) async -> UNNotificationPresentationOptions { [.banner, .list] }

  nonisolated func userNotificationCenter(_: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let folder = response.notification.request.content.userInfo["folder"] as? String
    await open(folder)
  }

  private func open(_ folder: String?) {
    // The job can have ended since.
    guard let folder, NSWorkspace.shared.open(URL(fileURLWithPath: folder)) else { return openT3() }
  }
}
