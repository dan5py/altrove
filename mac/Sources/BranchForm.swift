import SwiftUI

/// The base only for a new branch: one that exists has its own start.
struct BranchAnswer: Encodable {
  let branch: String
  let base: String?
}

struct BranchForm<Project: View>: View {
  let question: BranchQuestion

  /// A station can ask without the user.
  let isFromT3: Bool
  let isLoading: Bool
  let isStarting: Bool
  let cancel: () -> Void
  let start: (BranchAnswer) -> Void
  @ViewBuilder let project: Project

  @State private var branch: String
  @State private var chosenBase: String?
  @FocusState private var isTyping: Bool

  init(
    question: BranchQuestion, isFromT3: Bool = false, isLoading: Bool = false, isStarting: Bool = false,
    cancel: @escaping () -> Void, start: @escaping (BranchAnswer) -> Void, @ViewBuilder project: () -> Project
  ) {
    self.question = question
    self.isFromT3 = isFromT3
    self.isLoading = isLoading
    self.isStarting = isStarting
    self.cancel = cancel
    self.start = start
    self.project = project()
    _branch = State(initialValue: question.refused?.branch ?? "")
    _chosenBase = State(initialValue: question.refused?.base)
  }

  private var base: String { chosenBase ?? question.base }
  private var isExisting: Bool { question.branches.contains(branch) }

  private var matches: [String] {
    guard !branch.isEmpty, !isExisting else { return question.branches }

    return question.branches.filter { $0.localizedCaseInsensitiveContains(branch) }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      JobTitle(station: question.station) { project }

      VStack(alignment: .leading, spacing: 6) {
        TextField("Branch", text: $branch, prompt: Text("feat/search"))
          .textFieldStyle(.roundedBorder)
          .controlSize(.large)
          .autocorrectionDisabled()
          .focused($isTyping)
          .onChange(of: branch) { _, typed in branch = typed.replacingOccurrences(of: " ", with: "-") }
        origin
      }
      .disabled(isStarting)

      if let problem { warning(problem) }
      if let group = question.group { warning(firstJob(group)) }
      if !matches.isEmpty { existing.disabled(isStarting) }
      buttons
    }
    .padding(20)
    .frame(width: FormPanel.width)
    .onChange(of: question.folder) { chosenBase = nil }
    // A field that was disabled has lost the keyboard.
    .onChange(of: isStarting) { if !isStarting { isTyping = true } }
  }

  /// Until the user changes what was wrong. Without a branch it is about the project.
  private var problem: String? {
    guard !isStarting, let refused = question.refused else { return nil }
    let isSame = refused.branch == branch && (refused.base ?? question.base) == base

    return refused.branch.isEmpty || isSame ? refused.why : nil
  }

  private func firstJob(_ group: String) -> String {
    "First job: ties the project to the \(group) stations."
      + (isFromT3 ? " Cancel if you did not ask for it in T3 Code." : "")
  }

  private func warning(_ text: String) -> some View {
    Label(text, systemImage: "exclamationmark.triangle.fill")
      .font(.callout)
      .foregroundStyle(.orange)
      .lineLimit(3)
      .fixedSize(horizontal: false, vertical: true)
      .help(text)
  }

  private var origin: some View {
    HStack(spacing: 4) {
      Text(isExisting ? "Continues this branch" : "New branch from")
      if !isExisting { baseMenu }
      Spacer()
      if isLoading { ProgressView().controlSize(.small) }
    }
    .font(.callout)
    .foregroundStyle(.secondary)
    .frame(height: 20)
  }

  private var baseMenu: some View {
    Menu(nameOf(base)) {
      Picker("Start from", selection: Binding { base } set: { chosenBase = $0 }) {
        ForEach([question.base] + question.bases.filter { $0 != question.base }, id: \.self) { Text(nameOf($0)) }
      }
      .pickerStyle(.inline)
      .labelsHidden()
    }
    .menuStyle(.borderlessButton)
    .fixedSize()
  }

  /// Empty if the repositories of the project have different ones.
  private func nameOf(_ base: String) -> String { base.isEmpty ? "the default branch" : base }

  private var existing: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(matches, id: \.self) { name in
          Button { branch = name } label: {
            Label(name, systemImage: "arrow.triangle.branch")
              .lineLimit(1)
              .truncationMode(.middle)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 8)
              .padding(.vertical, 5)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .background(name == branch ? AnyShapeStyle(.selection) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 5))
        }
      }
      .padding(4)
    }
    .frame(height: min(CGFloat(matches.count), 5) * 27 + 8)
    .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 8))
  }

  private var buttons: some View {
    HStack {
      if isStarting {
        ProgressView().controlSize(.small)
        Text("Starting. The first time can take a few minutes").font(.callout).foregroundStyle(.secondary)
      }
      Spacer()

      // The job goes on without the window.
      Button(isStarting ? "Close" : "Cancel", role: .cancel, action: cancel).keyboardShortcut(.cancelAction)
      if !isStarting {
        Button("Start Job") { start(BranchAnswer(branch: branch, base: isExisting || base.isEmpty ? nil : base)) }
          .keyboardShortcut(.defaultAction)
          .disabled(branch.isEmpty || isLoading || question.folder.isEmpty)
      }
    }
    .controlSize(.large)
  }
}

struct JobTitle<Project: View>: View {
  let station: String
  @ViewBuilder let project: Project

  var body: some View {
    HStack(spacing: 12) {
      Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 44, height: 44)

      VStack(alignment: .leading, spacing: 2) {
        Text("Start a job on \(station)").font(.headline)
        project.font(.callout).foregroundStyle(.secondary)
      }
    }
  }
}

struct FolderName: View {
  let folder: String

  var body: some View {
    Text((folder as NSString).abbreviatingWithTildeInPath).lineLimit(1).truncationMode(.middle).help(folder)
  }
}
