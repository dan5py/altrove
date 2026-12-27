import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, uptime } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { z } from 'zod'

import { sshStation } from '../handoff/src/station.ts'
import type { Job, JobResult } from '../handoff/src/sync.ts'
import { readJson, writeJson } from './json-file.ts'
import { plain } from './layout.ts'
import { Problem } from './problem.ts'

const SavedRepo = z.object({
  /** Names the refs, so several stations can share one repository on the Mac. */
  name: z.string(),
  mac: z.string(),
  folder: z.string(),
  /** The repository on the Mac that the worktree belongs to, and the ref its work started from. */
  source: z.string(),
  baseRef: z.string(),
  /** The branch made for this job, which can go if it stays empty. */
  newBranch: z.string().optional(),
  /** The station's version he was shown, while there is a conflict to settle. */
  conflict: z.string().optional(),
})

const Agent = z.enum(['working', 'asking'])

/** A job in progress, as the Mac remembers it. */
const SavedJob = z.object({
  id: z.string(),
  station: z.string(),
  project: z.string(),
  /** The folder of the job on the station and on the Mac. With one repository, it is the repository. */
  workspace: z.string(),
  mac: z.string(),
  repos: z.array(SavedRepo),
  /** Missing in the jobs of versions before this field. */
  startedAt: z.string().optional(),
  /** Why nothing moves between the two sides, at the last exchange. */
  waiting: z.string().optional(),
  /** What the agent does meanwhile, if it is the agent that keeps the exchange waiting. */
  agent: Agent.optional(),
  /** The last exchange ended with an error, which `waiting` tells. */
  syncFailed: z.boolean().optional(),
  /** Of the dependencies, as the background sync has seen it. */
  install: z.enum(['running', 'done', 'failed']).optional(),
  /** Nothing to exchange: the station is being prepared, by the process with this id, or emptied. */
  starting: z.number().optional(),
  finishing: z.boolean().optional(),
  /** What this computer holds of the job, for the node to compare. Kept to ask again after a lost reply. */
  releaseProof: z.array(z.string()).optional(),
})

export type SavedRepo = z.output<typeof SavedRepo>
export type SavedJob = z.output<typeof SavedJob>

export function active(job: SavedJob): boolean {
  return !job.starting && !job.finishing
}

/** Recheck after taking the lock. A command or watcher can have read the job before it ended. */
export function requireActive(job: SavedJob): void {
  if (!load().some((current) => current.id === job.id && active(current))) {
    throw new Problem('NO_EXCHANGE', `Job of ${job.mac} is not active`, ['list'])
  }
}

const FILE = join(homedir(), '.local/state/altrove/jobs.json')

export const load = () => readJson(FILE, z.array(SavedJob), [])

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Tries to take a lock. Gives nothing, or what is known of who has it. */
function take(lock: string): { owner: number; age: number } | undefined {
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' })
    return undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }

  try {
    const owner = Number(readFileSync(lock, 'utf8') || Number.NaN)
    return { owner, age: Date.now() - statSync(lock).mtimeMs }
  } catch {
    // It has just been released.
    return take(lock)
  }
}

/** Runs `use` while no other process holds the same lock. Without patience, gives undefined if one does. */
function locked<T>(name: string, patienceMs: number, use: () => T): T | undefined {
  const lock = join(dirname(FILE), `${name}.lock`)
  const start = Date.now()

  mkdirSync(dirname(FILE), { recursive: true })

  for (let other = take(lock); other; other = take(lock)) {
    const { owner, age } = other

    // After a restart another process can have the same id. A lock is empty only for the moment it takes to write it.
    const isAbandoned = age > uptime() * 1000 || (owner ? !isAlive(owner) : age > 5_000)
    if (isAbandoned) rmSync(lock, { force: true })
    else if (!patienceMs) return undefined
    else if (Date.now() - start >= patienceMs) {
      throw new Problem('BUSY', `Another altrove command is still running (pid ${owner})`)
    }

    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
  }

  try {
    return use()
  } finally {
    rmSync(lock, { force: true })
  }
}

/** Changes the list of jobs. Commands and the running exchange can do it at the same moment. */
export function update(next: (jobs: SavedJob[]) => SavedJob[]): void {
  locked('jobs', 10_000, () => {
    writeJson(`${FILE}.new`, next(load()), 0o600)
    renameSync(`${FILE}.new`, FILE)
  })
}

/** One exchange of a job at a time. A command waits for its turn, the background exchange skips it. */
export const exclusively = <T>(job: SavedJob, use: () => T): T => locked(job.id, 60_000, use)!

export function ifNobodyElse<T>(job: SavedJob, use: () => T): T | undefined {
  return locked(job.id, 0, use)
}

export function open(job: SavedJob): Job {
  return {
    station: sshStation(job.station, job.workspace),
    repos: job.repos,
  }
}

/** The job of a folder: its worktree, or the project it was started from. Also the repository, inside a worktree. */
export function find(folder = process.cwd()): { job: SavedJob; repo: SavedRepo | undefined } {
  const real = realpathSync(resolve(folder))

  const inside = (parent: string) =>
    existsSync(parent) && (real + sep).startsWith(realpathSync(parent) + sep)

  const jobs = load()
  const job = jobs.find(({ mac }) => inside(mac))
  if (job) return { job, repo: job.repos.find(({ mac }) => inside(mac)) }

  const started = jobs.filter(({ mac, station, repos }) => {
    const project = mac.slice(0, -station.length - 1)
    const isProject = existsSync(project) && real === realpathSync(project)

    return isProject || repos.some(({ source }) => inside(source))
  })

  if (!started.length) throw new Problem('NO_JOB', `No job for ${real}`, ['list'])
  if (started.length > 1) {
    const choices = started.map(({ station, mac }) => `  ${station}  ${mac}`)
    throw new Problem(
      'SEVERAL_JOBS',
      `Several jobs for this project\nPass the station (wait, forward, done) or the folder (sync, resolve, sign). For run, cd to the folder.\n${choices.join('\n')}`
    )
  }

  return { job: started[0]!, repo: undefined }
}

/** The job of a station, or without a name the one of this folder. */
export function jobOn(station: string | undefined): SavedJob {
  if (!station) return find().job

  const job = load().find((candidate) => candidate.station === station)
  if (!job) throw new Problem('NO_JOB', `No job on ${station}`, ['list'])

  return job
}

/** Changes what is remembered of one job. */
export function change(job: SavedJob, changes: Partial<SavedJob>): void {
  update((jobs) => jobs.map((other) => (other.id === job.id ? { ...other, ...changes } : other)))
}

export function forget(job: SavedJob): void {
  update((jobs) => jobs.filter(({ id }) => id !== job.id))
}

/**
 * Remembers the conflicts, and what the job waits for. The background exchange only adds new conflicts: `resolve` must
 * know the version he was shown, and he may not have noticed that the station went on. A command that prints them says
 * `shown`.
 */
export function noteResults(job: SavedJob, results: JobResult, shown: boolean): void {
  const noted = ({ name, conflict }: SavedRepo) => {
    const result = results[name]

    // The conflict is still there while an agent works, and so is the version he saw.
    if (!result || result.state === 'waiting') return conflict
    if (result.state !== 'conflict') return undefined

    return shown ? result.theirs : (conflict ?? result.theirs)
  }

  // From the file, because a command can have noted another version since the background exchange read the job.
  const saved = load().find(({ id }) => id === job.id)
  if (!saved) return

  const { waiting, agent } = waitOf(results)
  const isSame = saved.waiting === waiting && saved.agent === agent && !saved.syncFailed
  if (isSame && saved.repos.every((repo) => noted(repo) === repo.conflict)) return

  update((jobs) =>
    jobs.map((other) => {
      if (other.id !== job.id) return other

      const repos = other.repos.map((repo) => ({ ...repo, conflict: noted(repo) }))

      return { ...other, waiting, agent, syncFailed: undefined, repos }
    })
  )
}

/** Every command and the app read it again and again, and a station can send a text of any length. */
const short = (text: string) => plain(text.slice(0, 500))

function waitOf(results: JobResult): Pick<SavedJob, 'waiting' | 'agent'> {
  const result = Object.values(results).find(({ state }) => state === 'waiting')
  if (result?.state !== 'waiting') return {}

  // Both come from the station, and a value that the file cannot have would stop every command from reading it.
  const agent = Agent.safeParse(result.agent).data

  return { waiting: short(String(result.reason)), agent }
}

/** For an exchange that failed, so that what the one before said does not look current. */
export function noteFailure(job: SavedJob, message: string): void {
  const waiting = short(`sync failed: ${message.split('\n')[0]}`)
  const saved = load().find(({ id }) => id === job.id)
  if (saved?.waiting === waiting && saved.syncFailed) return

  change(job, { waiting, agent: undefined, syncFailed: true })
}
