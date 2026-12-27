import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { execa } from 'execa'

import { PRIVATE } from '../handoff/src/ssh.ts'
import { quote } from '../handoff/src/station.ts'
import { isAlive, jobOn, requireActive } from './jobs.ts'
import type { SavedJob } from './jobs.ts'

/**
 * Runs a command in the folder of the station that matches this one, as in a terminal there. Gives its exit code. What it
 * reads and prints goes straight through, so that it can be part of a pipe.
 */
export async function runThere(command: string[]): Promise<number> {
  const job = jobOn(undefined)
  const folder = matching(job, process.cwd())

  // One word can be a whole line for the shell. Several are a program with its arguments, and stay as they are.
  const line = command.length === 1 ? command[0]! : command.map(quote).join(' ')
  const isTerminal = process.stdin.isTTY && process.stdout.isTTY

  const close = noteOpen(job.station, line)
  try {
    // While it starts or ends, the station can be emptied under the command. After the note, because `altrove done` first
    // says that the job ends and then reads the notes: in this order one of the two always sees the other.
    requireActive(job)

    const done = await execa(
      'ssh',
      [
        ...PRIVATE,
        ...(isTerminal ? ['-t', '-o', 'LogLevel=ERROR'] : []),
        job.station,
        `cd ${quote(folder)} && exec bash -lc ${quote(line)}`,
      ],
      { stdio: 'inherit', reject: false }
    )

    return done.exitCode ?? 1
  } finally {
    close()
  }
}

/** One file for each command that is open, with the id of its process as the name. */
const OPEN = join(homedir(), '.local/state/altrove/running')

/** Says that this process has a command open. Gives how to take that back. */
function noteOpen(station: string, line: string): () => void {
  const note = join(OPEN, String(process.pid))

  mkdirSync(OPEN, { recursive: true })
  writeFileSync(note, `${station}\n${line}`, { mode: 0o600 })

  return () => rmSync(note, { force: true })
}

/** What `altrove run` still has open on a station, from any terminal of this computer. */
export function runningOn(station: string): string[] {
  if (!existsSync(OPEN)) return []

  return readdirSync(OPEN).flatMap((pid) => {
    const note = join(OPEN, pid)

    // A process that was killed leaves its file.
    if (!isAlive(Number(pid))) {
      rmSync(note, { force: true })
      return []
    }

    const [name, ...line] = readFileSync(note, 'utf8').split('\n')

    return name === station ? [line.join('\n')] : []
  })
}

/** The folder of the station for one of this computer: in the job, or in the repository that it was started from. */
export function matching({ mac, workspace, repos }: SavedJob, here: string): string {
  const pairs = [
    ...repos.flatMap((repo) => [
      { local: repo.mac, there: repo.folder },
      { local: repo.source, there: repo.folder },
    ]),
    { local: mac, there: workspace },
  ]

  for (const { local, there } of pairs) {
    if (!existsSync(local)) continue

    const inside = relative(realpathSync(local), realpathSync(here))
    if (inside === '') return there
    if (!inside.startsWith('..')) return `${there}/${inside}`
  }

  return workspace
}
