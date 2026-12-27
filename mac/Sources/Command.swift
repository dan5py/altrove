import Foundation

enum Files {
  static let home = FileManager.default.homeDirectoryForCurrentUser
  static let state = home.appending(path: ".local/state/altrove")
  static let notices = state.appending(path: "notices")
  /// Where the app is, for `cli/desktop.ts`.
  static let app = state.appending(path: "app")
  static let service = home.appending(path: "Library/LaunchAgents/altrove.sync.plist")
}

struct Failure: LocalizedError {
  let errorDescription: String?
}

enum Command {
  /// The same Node and the same version of altrove as the background sync. An app does not get the PATH of the terminal.
  private struct Service: Decodable {
    let ProgramArguments: [String]
    let EnvironmentVariables: [String: String]?
  }

  /// What `altrove` prints instead of the result when it refuses.
  private struct Refusal: Decodable {
    let message: String
  }

  /// Some commands are about the project of the folder where they run.
  static func run<T: Decodable & Sendable>(
    _ arguments: [String], in folder: String? = nil, as type: T.Type
  ) async throws -> T {
    guard let data = try? Data(contentsOf: Files.service),
      let service = try? PropertyListDecoder().decode(Service.self, from: data),
      service.ProgramArguments.count == 2
    else { throw Failure(errorDescription: "Background sync not installed: altrove service install") }

    let watch = URL(fileURLWithPath: service.ProgramArguments[1])
    let main = watch.deletingLastPathComponent().appending(path: "main.\(watch.pathExtension)")

    let process = Process()
    process.executableURL = URL(fileURLWithPath: service.ProgramArguments[0])
    process.arguments = [main.path] + arguments + ["--json"]
    process.environment = ProcessInfo.processInfo.environment.merging(service.EnvironmentVariables ?? [:]) { $1 }

    if let folder { process.currentDirectoryURL = URL(fileURLWithPath: folder) }

    let output = Pipe()
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice

    return try await Task.detached {
      try process.run()
      let answer = output.fileHandleForReading.readDataToEndOfFile()
      process.waitUntilExit()

      // Not by the exit code: a conflict has one of its own, and still gives the result.
      if let result = try? JSONDecoder().decode(T.self, from: answer) { return result }

      let refusal = try? JSONDecoder().decode(Refusal.self, from: answer)
      throw Failure(errorDescription: refusal?.message ?? "Cannot read the answer from altrove \(arguments[0])")
    }.value
  }
}
