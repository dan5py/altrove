import { execa, ExecaError } from 'execa'

import { PRIVATE } from '../handoff/src/ssh.ts'
import { quote } from '../handoff/src/station.ts'

/** A program that failed. The message is what it wrote as an error. */
export class ProgramFailed extends Error {
  readonly stdout: string

  constructor({ stderr, stdout, shortMessage }: ExecaError) {
    super(String(stderr ?? '').trim() || shortMessage)
    this.stdout = String(stdout ?? '').trim()
  }
}

export interface RunOptions {
  /** In milliseconds. 0 waits for ever. */
  timeout?: number
  env?: Record<string, string>
  input?: Uint8Array
}

/** Runs a program without blocking the others, and gives what it printed. */
export async function run(program: string, args: string[], options: RunOptions = {}) {
  try {
    const { stdout } = await execa(program, args, { timeout: 180_000, ...options })
    return stdout.trim()
  } catch (error) {
    throw error instanceof ExecaError ? new ProgramFailed(error) : error
  }
}

// The first copy of a large repository can take long. Messages in English, because startOf looks for one of them.
export function runGit(repo: string, args: string[], env: Record<string, string> = {}) {
  return run('git', ['-C', repo, '-c', 'core.hooksPath=/dev/null', ...args], {
    timeout: 0,
    env: { LC_ALL: 'C', ...env },
  })
}

export function onStation(name: string, script: string) {
  return run('ssh', [...PRIVATE, name, `bash -lc ${quote(script)}`])
}
