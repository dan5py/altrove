import ServiceManagement
import SwiftUI

struct Panel: View {
  @ObservedObject var stations: Stations

  /// The panel closes by itself only when another app comes to the front, so not if that app is there already.
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Divider()

      VStack(alignment: .leading, spacing: 2) {
        if let problem = stations.problem { Warning(text: problem) }
        if !stations.isSyncing { syncStopped }

        ForEach(stations.all) { StationRow(station: $0, stations: stations) }
        ForEach(stations.silent, id: \.self) { Warning(text: "Unreachable: \($0)") }

        if stations.isEmpty { empty }
      }
      .padding(6)

      Divider()
      footer
    }
    .frame(width: 340)
    .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in stations.refresh() }
  }

  private var header: some View {
    HStack {
      Text("Altrove").font(.headline)
      Spacer()
      Text(stations.summary).foregroundStyle(.secondary).monospacedDigit()
      settings
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
  }

  private var syncStopped: some View {
    HStack(spacing: 0) {
      Warning(text: "Background sync stopped")
      Spacer()
      Button("Start", action: stations.startSync)
        .controlSize(.small)
        .disabled(stations.isStartingSync)
        .padding(.trailing, 8)
    }
  }

  private var empty: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("No stations yet")
      Text("altrove create <name>").font(.callout.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
    }
    .padding(8)
  }

  private var settings: some View {
    Menu("Settings", systemImage: "gearshape") {
      LoginToggle()
      Divider()
      Button("Quit Altrove") { NSApp.terminate(nil) }
    }
    .labelStyle(.iconOnly)
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
  }

  private var footer: some View {
    Button {
      openT3()
      dismiss()
    } label: {
      Text("Open T3 Code").frame(maxWidth: .infinity)
    }
    .controlSize(.large)
    .padding(10)
  }
}

/// macOS keeps the choice, and the user can also change it in System Settings.
private struct LoginToggle: View {
  @State private var isOn = SMAppService.mainApp.status == .enabled

  var body: some View {
    Toggle("Start at Login", isOn: $isOn)
      .onChange(of: isOn) { _, wanted in
        if wanted { try? SMAppService.mainApp.register() } else { try? SMAppService.mainApp.unregister() }

        let status = SMAppService.mainApp.status
        if status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        isOn = status == .enabled
      }
  }
}

private struct Warning: View {
  let text: String

  var body: some View {
    Label(text, systemImage: "exclamationmark.triangle.fill")
      .font(.callout)
      .foregroundStyle(.orange)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
      .padding(8)
  }
}

// MARK: - A station

private struct StationRow: View {
  let station: Station
  @ObservedObject var stations: Stations

  @State private var isConfirming = false
  @Environment(\.dismiss) private var dismiss

  private var isEnding: Bool { stations.ending.contains(station.name) }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 10) {
        light
        title
        Spacer(minLength: 4)
        if !isConfirming { trailing }
      }

      if isConfirming { confirmation }
      if let conflicts = station.conflicts {
        let names = conflicts.map { ($0 as NSString).lastPathComponent }.joined(separator: ", ")
        trouble("Conflict in \(names)") { stations.showConflict(of: station) }
      }
      if station.install == "failed" { trouble("Dependency install failed") { stations.showInstall(of: station) } }
      if let note = stations.notes[station.name] { NoteView(text: note) { stations.notes[station.name] = nil } }
    }
    .padding(8)
    .background(.quaternary.opacity(station.hasJob ? 0.5 : 0), in: .rect(cornerRadius: 8))
  }

  private var light: some View {
    Circle()
      .fill(station.color)
      .frame(width: 8, height: 8)
      .accessibilityHidden(true)
  }

  private var title: some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(station.name).fontWeight(.medium)
      if let work = station.work {
        Text(work).font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(work)
      }
      if let progress = station.progress {
        Text(progress).font(.caption).foregroundStyle(.secondary).lineLimit(1).help(progress)
      }
    }
  }

  @ViewBuilder private var trailing: some View {
    if isEnding || station.isMoving {
      Text(isEnding ? "Ending" : station.status).font(.callout).foregroundStyle(.secondary)
      ProgressView().controlSize(.small)
    } else if station.state == .busy {
      if !station.running { Text("Off").font(.callout).foregroundStyle(.secondary) }
      if let started = station.started { Elapsed(since: started) }
      icons
    } else if station.state == .interrupted {
      Button("Clean Up") { stations.end(station) }.controlSize(.small)
    } else {
      Text(station.status).font(.callout).foregroundStyle(.secondary)
      if station.state == .held, let started = station.started { Elapsed(since: started) }
      if station.state == .free { newJob }
    }
  }

  private var newJob: some View {
    Button("New Job", systemImage: "plus.circle") {
      NewJob.show(on: station, stations)
      dismiss()
    }
    .labelStyle(.iconOnly)
    .buttonStyle(.borderless)
    .foregroundStyle(.primary)
    .help("Start a job on \(station.name)")
  }

  private var icons: some View {
    HStack(spacing: 10) {
      if let folder = station.folder {
        openMenu(for: folder)
      }
      Button("End Job", systemImage: "checkmark.circle") { isConfirming = true }
        .foregroundStyle(.primary)
        .help("End the job and free the station")
    }
    .labelStyle(.iconOnly)
    .buttonStyle(.borderless)
  }

  private func openMenu(for folder: String) -> some View {
    Menu("Open Folder", systemImage: "folder") {
      ForEach(FolderApp.installed) { app in
        Button {
          app.open(folder)
          dismiss()
        } label: {
          Label { Text(app.name) } icon: { Image(nsImage: app.icon) }
        }
        .labelStyle(.titleAndIcon)
      }
    }
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
    .help("Open \(folder)")
  }

  private var confirmation: some View {
    HStack {
      Text("End this job?").font(.callout)
      Spacer()
      Button("Cancel") { isConfirming = false }
      Button("End Job") {
        isConfirming = false
        stations.end(station)
      }
      .buttonStyle(.borderedProminent)
    }
    .controlSize(.small)
  }

  private func trouble(_ text: String, show: @escaping () -> Void) -> some View {
    HStack {
      Text(text).font(.callout).foregroundStyle(.orange)
      Spacer()
      Button("Show", action: show).controlSize(.small)
    }
  }
}

/// How long a job or a hold has been there.
private struct Elapsed: View {
  let since: Date

  var body: some View {
    TimelineView(.periodic(from: since, by: 60)) { context in
      let time = Duration.seconds(max(0, context.date.timeIntervalSince(since)))

      Text(time, format: .units(allowed: [.days, .hours, .minutes], width: .narrow, maximumUnitCount: 2, fractionalPart: .hide(rounded: .down)))
        .font(.callout)
        .foregroundStyle(.secondary)
        .monospacedDigit()
        .fixedSize()
    }
    .help("Started \(since.formatted(date: .abbreviated, time: .shortened))")
  }
}

/// What `altrove` answered. It can have commands to copy.
private struct NoteView: View {
  let text: String
  let close: () -> Void

  var body: some View {
    HStack(alignment: .top) {
      ScrollView {
        Text(text)
          .font(.caption.monospaced())
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .frame(maxHeight: 200)
      .fixedSize(horizontal: false, vertical: true)

      Button("Close", systemImage: "xmark", action: close).labelStyle(.iconOnly).buttonStyle(.borderless)
    }
    .padding(8)
    .background(.background.opacity(0.6), in: .rect(cornerRadius: 6))
  }
}

extension Station {
  /// As in the menu bar.
  fileprivate var color: Color {
    switch signal {
    case .syncStopped, .problem: .orange
    case .request: .blue
    case .yourTurn: .green
    case nil: running && state != .free ? .primary : .secondary.opacity(0.5)
    }
  }
}
