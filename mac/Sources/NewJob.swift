import SwiftUI

struct LocalProject: Decodable, Identifiable {
  let name: String
  let folder: String

  /// The stations it is tied to, after its first job.
  let group: String?

  var id: String { folder }

  /// The folder that contains it. Short, because a menu gives two lines to a long subtitle, also when one is enough.
  var place: String {
    let parent = ((folder as NSString).deletingLastPathComponent as NSString).abbreviatingWithTildeInPath
    return parent.count > 40 ? "\(parent.prefix(15))...\(parent.suffix(22))" : parent
  }
}

private struct ProjectList: Decodable {
  let projects: [LocalProject]
}

private struct ProjectBranches: Decodable {
  let base: String
  let bases: [String]
  let branches: [String]
}

private struct StartedJob: Decodable {
  let station: String
}

/// A job that the user starts from the panel, with the same form as one from T3 Code.
@MainActor final class NewJob: ObservableObject {
  let station: Station

  @Published private(set) var projects: [LocalProject] = []
  @Published private(set) var chosen: LocalProject?
  @Published private(set) var question: BranchQuestion
  @Published private(set) var isLoading = true
  @Published private(set) var isStarting = false

  /// The one with a window. There is never more than one.
  private static var open: NewJob?

  private let stations: Stations
  private var panel: FormPanel?

  init(on station: Station, _ stations: Stations) {
    self.station = station
    self.stations = stations
    question = .init(station: station.name, folder: "", base: "", bases: [], branches: [])
  }

  var tied: [LocalProject] { projects.filter { $0.group == station.group } }

  /// Those of other groups are not here: the work of different clients stays apart, and only the terminal moves a project.
  var untied: [LocalProject] { projects.filter { $0.group == nil } }

  /// By the folder that contains them, the last used first.
  var untiedPlaces: [(place: String, projects: [LocalProject])] {
    let byPlace = Dictionary(grouping: untied, by: \.place)
    var seen = Set<String>()

    return untied.map(\.place).filter { seen.insert($0).inserted }.map { ($0, byPlace[$0] ?? []) }
  }

  static func show(on station: Station, _ stations: Stations) {
    // For the same station, what the user has typed stays.
    if open?.station.name != station.name {
      open?.close()
      open = NewJob(on: station, stations)
      open?.makePanel()
    }

    open?.panel?.makeKeyAndOrderFront(nil)
  }

  private func makePanel() {
    panel = FormPanel(NewJobForm(job: self))
    Task { await load() }
  }

  func load() async {
    isLoading = true
    defer { isLoading = false }

    do {
      projects = try await Command.run(["projects"], as: ProjectList.self).projects

      // One without a group has to be chosen, because its first job ties it to these stations.
      if let last = tied.first { await choose(last) }
    } catch {
      fail(error)
    }
  }

  func choose(_ project: LocalProject) async {
    chosen = project
    question = .init(
      station: station.name, folder: project.folder, base: "", bases: [], branches: [],
      group: project.group == nil ? station.group : nil)
    isLoading = true
    defer { isLoading = false }

    do {
      let found = try await Command.run(["branches"], in: project.folder, as: ProjectBranches.self)
      guard chosen?.id == project.id else { return }

      (question.base, question.bases, question.branches) = (found.base, found.bases, found.branches)
    } catch {
      fail(error)
    }
  }

  private func fail(_ error: Error) {
    question.refused = .init(branch: "", base: nil, why: error.localizedDescription)
  }

  func start(_ answer: BranchAnswer) {
    let base = answer.base.flatMap { $0 == question.base ? nil : ["--base", $0] } ?? []
    isStarting = true

    Task {
      do {
        _ = try await Command.run(["job", answer.branch, "--on", station.name] + base, in: question.folder, as: StartedJob.self)
        close()
      } catch {
        refuse(answer, error.localizedDescription)
      }
      isStarting = false
      stations.refresh()
    }
  }

  func close() {
    panel?.close()
    panel = nil
    if Self.open === self { Self.open = nil }
  }

  private func refuse(_ answer: BranchAnswer, _ why: String) {
    question.refused = .init(branch: answer.branch, base: answer.base, why: why)

    // The user has closed the window meanwhile.
    if panel == nil { stations.notes[station.name] = why }
  }
}

struct NewJobForm: View {
  @ObservedObject var job: NewJob

  var body: some View {
    BranchForm(
      question: job.question, isLoading: job.isLoading, isStarting: job.isStarting, cancel: job.close, start: job.start
    ) { projectMenu }
  }

  private var projectMenu: some View {
    Menu(job.chosen?.name ?? "Choose a project") {
      Section("Projects on \(job.station.group)") {
        ForEach(job.tied) { project in
          Button {
            choose(project)
          } label: {
            Text(project.name)
            Text(project.place)
          }
        }
      }
      Menu("Other projects in T3 Code") {
        ForEach(job.untiedPlaces, id: \.place) { place, projects in
          Section(place) { ForEach(projects, content: item) }
        }
      }
    }
    .menuStyle(.borderlessButton)
    .fixedSize()
    .disabled(job.isStarting)
    .help(job.chosen?.folder ?? "")
  }

  private func item(_ project: LocalProject) -> some View {
    Button(project.name) { choose(project) }
  }

  private func choose(_ project: LocalProject) {
    Task { await job.choose(project) }
  }
}
