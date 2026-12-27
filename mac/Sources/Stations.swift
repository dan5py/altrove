import Foundation

/// What needs the user, the most urgent first. The text is for VoiceOver.
enum Signal: String, CaseIterable {
  case syncStopped = "background sync stopped"
  case problem = "problem"
  case request = "an agent is waiting for your answer"
  case yourTurn = "files to commit"
}

struct Station: Decodable, Identifiable {
  enum State: String, Decodable {
    case free, busy, held, starting, interrupted, emptying, unassigned, failed
  }

  enum Agent: String, Decodable {
    case working, asking
  }

  let name: String
  let running: Bool
  let state: State
  let project: String?
  let branches: [String]?
  let folder: String?
  let conflicts: [String]?
  let waiting: String?
  let agent: Agent?
  let syncFailed: Bool?
  let uncommitted: Int?
  let install: String?
  private let startedAt: String?

  var id: String { name }

  /// As in `groupOf` of Altrove: `work-1` and `work-2` are `work`.
  var group: String { name.replacing(#/-\d+$/#, with: "") }
  var hasJob: Bool { [.busy, .starting, .interrupted].contains(state) }

  /// Meanwhile a station goes off and on by itself.
  var isMoving: Bool { state == .starting || state == .emptying }

  var started: Date? {
    startedAt.flatMap { try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0) }
  }

  var work: String? {
    switch state {
    case .held: "On hold, no job"
    case .unassigned: "Not empty, no job here"
    case .failed: "Last reset failed. The next job retries"
    case .interrupted: project.map { "\($0) · start interrupted" }
    default: project.map { ([$0] + (branches ?? [])).joined(separator: " · ") }
    }
  }

  var signal: Signal? {
    let isBroken = conflicts != nil || install == "failed" || syncFailed == true
    if isBroken || [.interrupted, .unassigned, .failed].contains(state) { return .problem }
    if agent == .asking { return .request }

    let isDone = state == .busy && waiting == nil && install != "running"
    return isDone && (uncommitted ?? 0) > 0 ? .yourTurn : nil
  }

  /// Whose turn it is: of the agent, or of who has to commit before the job can end.
  var progress: String? {
    guard state == .busy, conflicts == nil else { return nil }
    if install == "running" { return "Installing dependencies" }
    if let waiting { return waiting.prefix(1).uppercased() + waiting.dropFirst() }

    return uncommitted.map { $0 == 0 ? "Nothing to commit" : "\($0) \($0 == 1 ? "file" : "files") to commit" }
  }

  var status: String {
    switch state {
    case .starting: "Starting"
    case .emptying: "Emptying"
    case .free: running ? "Free" : "Off"
    default: running ? "" : "Off"
    }
  }
}

private struct StationList: Decodable {
  let stations: [Station]
  let silent: [String]
  let syncing: Bool
}

private struct Service: Decodable {
  let running: Bool
}

private struct EndedJob: Decodable {
  let notes: [String]
}

private struct Waited: Decodable {
  let station: String
}

private struct Outcomes: Decodable {
  struct Outcome: Decodable {
    let name: String
    let state: String
    let message: String
  }

  let repositories: [Outcome]
}

@MainActor final class Stations: ObservableObject {
  @Published private(set) var all: [Station] = []
  @Published private(set) var silent: [String] = []
  @Published private(set) var problem: String?
  @Published private(set) var isSyncing = true
  @Published private(set) var isStartingSync = false

  /// The stations whose job is ending because of a click here.
  @Published private(set) var ending: Set<String> = []

  /// By station: what the last command said.
  @Published var notes: [String: String] = [:]

  @Published private var hasAnswer = false
  private var isAsking = false
  private var jobsSeen: Date?

  var isEmpty: Bool { hasAnswer && all.isEmpty && silent.isEmpty && problem == nil }

  var signal: Signal? {
    if !isSyncing { return .syncStopped }
    if problem != nil || !silent.isEmpty { return .problem }

    let signals = all.compactMap(\.signal)
    return Signal.allCases.first(where: signals.contains)
  }

  var summary: String {
    guard !all.isEmpty else { return "" }

    return "\(all.count { $0.state == .free }) of \(all.count) free"
  }

  init() {
    refresh()

    // Each look asks the nodes over the network. A job that starts, ends or has a conflict changes the file at once.
    Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in Task { @MainActor in self.refresh() } }
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in Task { @MainActor in self.refreshIfChanging() } }
  }

  func refresh() {
    guard !isAsking else { return }
    isAsking = true

    Task {
      do {
        let list = try await Command.run(["list"], as: StationList.self)
        (all, silent, isSyncing, problem) = (list.stations, list.silent, list.syncing, nil)
        hasAnswer = true
      } catch {
        problem = error.localizedDescription
      }
      isAsking = false
    }
  }

  func startSync() {
    isStartingSync = true

    Task {
      do {
        isSyncing = try await Command.run(["service", "start"], as: Service.self).running
      } catch {
        problem = error.localizedDescription
      }
      isStartingSync = false
    }
  }

  /// `altrove done` refuses if anything would be lost. What `--discard` does stays in the terminal.
  func end(_ station: Station) {
    ending.insert(station.name)

    note(on: station) {
      defer { self.ending.remove(station.name) }
      return try await Command.run(["done", station.name], as: EndedJob.self).notes
    }
  }

  func showConflict(of station: Station) {
    guard let folder = station.folder else { return }

    note(on: station) {
      let outcomes = try await Command.run(["sync", folder], as: Outcomes.self).repositories

      // While the agent works nothing syncs, and the conflict is still there.
      let open = outcomes.filter { ["conflict", "waiting"].contains($0.state) }

      return open.isEmpty ? ["No conflicts left"] : open.map { "\($0.name)\n\($0.message)" }
    }
  }

  func showInstall(of station: Station) {
    note(on: station) {
      _ = try await Command.run(["wait", station.name], as: Waited.self)
      return ["Dependencies installed"]
    }
  }

  private func note(on station: Station, _ work: @escaping @MainActor () async throws -> [String]) {
    notes[station.name] = nil

    Task {
      do {
        let news = try await work()
        if !news.isEmpty { notes[station.name] = news.joined(separator: "\n\n") }
      } catch {
        notes[station.name] = error.localizedDescription
      }
      refresh()
    }
  }

  private func refreshIfChanging() {
    // It takes seconds, and nothing here says when it is over.
    if all.contains(where: { $0.state == .emptying }) { refresh() }

    let file = Files.state.appending(path: "jobs.json")
    let changed = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
    guard changed != jobsSeen, !isAsking else { return }

    jobsSeen = changed
    refresh()
  }
}
