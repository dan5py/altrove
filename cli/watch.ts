// What the background service runs: exchanges the work of every job while the user is logged in.
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, statSync, watch } from 'node:fs'
import { basename, extname, join, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

import { line } from '../handoff/src/git.ts'
import { followTurns } from '../handoff/src/station.ts'
import { sync } from '../handoff/src/sync.ts'
import type { Job } from '../handoff/src/sync.ts'
import { notify } from './desktop.ts'
import { outcomesOf, summaryOf } from './exchange.ts'
import { active, change, ifNobodyElse, load, noteFailure, noteResults, open } from './jobs.ts'
import type { SavedJob } from './jobs.ts'
import { plain } from './layout.ts'
import { tellOfNewVersion } from './new-version.ts'
import { asProblem } from './problem.ts'
import { noteRevision } from './service.ts'
import { followSilence } from './silence.ts'
import { waitForSetup } from './workspace.ts'

/** Editors and formatters write a file more than once. */
const QUIET_MS = 500
const POLL_MS = 5_000

/** T3 takes a moment to notice that a turn is over, after the agent says so. Until then it is asked again and again. */
const TURN_END_MS = 10_000

/** If the connection that follows the turns drops, the checks go on without it. */
const FOLLOW_AGAIN_MS = 30_000

/** After a job failed in a way that nobody expected. */
const RETRY_MS = 10_000

/** For the exchange in progress when the service is stopped. Its writes take much less, and launchd does not wait for ever. */
const STOP_MS = 3_000

/** Not a whole day: the computer can sleep, or be offline when it is time to ask npm. */
const NEW_VERSION_MS = 60 * 60_000

/** Tools that write all the time, such as a development server, must not put the exchange off for ever. */
const LONGEST_WAIT_MS = 10_000
const FULL_CHECK_MS = 60_000

/** After an exchange, the files that it has just written still make events for this long. */
const ECHO_MS = 500

interface Watched {
  saved: SavedJob
  job: Job
  /** The repositories that can have something new to send. */
  edited: Set<string>
  editedAt: number
  checkedAt: number
  fullCheckAt: number
  wroteAt: number
  /** Until when a turn that has just ended is worth asking about at once. */
  hurryUntil: number
  following: ChildProcess | undefined
  followedAt: number
  noteSilence: ReturnType<typeof followSilence>
  /** The last thing written in the log. */
  shown: string
  gitFiles: Map<string, { files: string[]; seen: string }>
}

const watched = new Set<string>()
const threads = new Set<Worker>()
let isStopping = false
let clones: ChildProcess | undefined

if (isMainThread) {
  noteRevision()
  startAll()

  // The window that asks for the branch exists only for a Mac.
  if (process.platform === 'darwin') answerClones()

  lookForNewVersion()
  setInterval(lookForNewVersion, NEW_VERSION_MS)

  // Often, because he can save a file right after starting a job.
  const timer = setInterval(startAll, 500)

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    // For every signal, because a second one without a listener would end the exchange that the first is waiting for.
    process.on(signal, () => {
      if (isStopping) return

      isStopping = true
      clearInterval(timer)
      stopAll()
    })
  }
} else {
  // It arrives between two exchanges, so none is left halfway, with the index of a repository locked.
  parentPort!.once('message', () => process.exit())
  parentPort!.unref()

  keepWatching(workerData as SavedJob)
}

function stopAll(): void {
  clones?.kill()

  if (!threads.size) process.exit()

  // `process.exit` waits for the threads, and one can be waiting for a station that does not answer.
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), STOP_MS)

  for (const thread of threads) {
    thread.on('exit', () => {
      if (!threads.size) process.exit()
    })

    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread has no origin, unlike a window.
    thread.postMessage('stop')
  }
}

/** Starts again after an error, such as a list of jobs that cannot be read. */
function answerClones(): void {
  const program = join(import.meta.dirname, `clones${extname(import.meta.filename)}`)
  clones = spawn(process.execPath, [program], { stdio: 'inherit' })

  clones.on('exit', () => {
    if (!isStopping) setTimeout(answerClones, RETRY_MS)
  })
}

function lookForNewVersion(): void {
  // An error, such as settings that cannot be read, must not stop the exchange.
  tellOfNewVersion().catch((error: Error) => console.error(plain(`new version: ${error.message}`)))
}

/** An exchange stops its thread until it is over. With a thread each, a job does not wait for the station of another. */
function startAll(): void {
  for (const job of load()) {
    if (!active(job) || watched.has(job.id) || !existsSync(job.mac)) continue

    watched.add(job.id)

    // A failure, such as a folder removed at the wrong moment, must not stop the exchange of the other jobs.
    const thread = new Worker(new URL(import.meta.url), { workerData: job })
    threads.add(thread)

    thread
      .on('error', (error) => console.error(plain(`${basename(job.mac)}: ${error.stack}`)))
      .on('exit', (code) => {
        threads.delete(thread)
        setTimeout(() => watched.delete(job.id), code ? RETRY_MS : 0)
      })
  }
}

/** Exchanges after he stops typing, and every few seconds to notice when a turn ends. */
function keepWatching(saved: SavedJob): void {
  const state: Watched = {
    saved,
    job: open(saved),
    edited: new Set(),
    editedAt: 0,
    checkedAt: 0,
    fullCheckAt: 0,
    wroteAt: 0,
    hurryUntil: 0,
    following: undefined,
    followedAt: 0,
    noteSilence: followSilence(saved.station),
    shown: '',
    gitFiles: new Map(),
  }

  const watcher = watch(saved.mac, { recursive: true }, (_, file) => {
    if (file) noticeEdit(state, file)
  })

  // Also when this thread fails, because a child process outlives it.
  process.once('exit', () => state.following?.kill())

  // On Linux the number of watched folders has a limit. The full check notices the edits anyway.
  watcher.on('error', () => {})

  // An error here must not end the thread, which would stop the exchange.
  void followInstall(saved).catch((error: Error) =>
    console.error(`${basename(saved.mac)}: ${error.message}`)
  )

  const timer = setInterval(() => {
    if (!isTime(state)) return

    if (existsSync(saved.mac) && isCurrent(saved)) {
      exchangeAndTell(state)
      return
    }

    // With nothing left to wait for, the thread ends.
    watcher.close()
    state.following?.kill()
    clearInterval(timer)
  }, 100)
}

/** Says how the installation of the dependencies ends. Once for each job, also if the service starts again meanwhile. */
async function followInstall(saved: SavedJob): Promise<void> {
  const { station } = saved
  if (saved.install === 'done' || saved.install === 'failed') return

  change(saved, { install: 'running' })

  while (isCurrent(saved)) {
    try {
      await waitForSetup(saved)
      change(saved, { install: 'done' })

      return
    } catch (error) {
      const { code, message } = asProblem(error)
      if (code === 'SETUP_FAILED') {
        // As prepare.sh writes them: what it was doing, then what went wrong.
        const step = message.split('\n').findLast((text) => text.startsWith('== ')) ?? ''

        change(saved, { install: 'failed' })

        notify(
          station,
          `Dependency install failed on ${station}`,
          plain(`${step.slice(3)}\nRun: altrove wait ${station}`)
        )

        return
      }

      // The connection dropped, for example while the Mac was asleep.
      await sleep(RETRY_MS)
    }
  }
}

/** Keeps a connection open that says when a turn ends. Call it after an exchange, which leaves the code there. */
function follow(state: Watched): void {
  const { saved, following, followedAt } = state
  if (following || Date.now() - followedAt < FOLLOW_AGAIN_MS) return

  const child = followTurns(saved.station, saved.workspace)
  state.following = child
  state.followedAt = Date.now()

  const forget = () => (state.following = undefined)
  child.on('error', forget).on('close', forget)

  child.stdout?.on('data', () => (state.hurryUntil = Date.now() + TURN_END_MS))
}

function isCurrent({ id }: SavedJob): boolean {
  return load().some((other) => other.id === id && active(other))
}

function noticeEdit(state: Watched, file: string): void {
  if (/(^|\/)(\.git|node_modules)(\/|$)/.test(file)) return

  const { saved, job } = state
  const path = `${saved.mac}${sep}${file}`
  const repo = saved.repos.find(({ mac }) => path.startsWith(mac + sep))
  if (!repo) return

  state.edited.add(repo.name)

  const now = Date.now()
  if (now - state.wroteAt < ECHO_MS) return

  // One announcement per burst of saves, and another if an exchange has told the station meanwhile that it has everything.
  const isFirst = now - state.editedAt > QUIET_MS || state.editedAt < state.checkedAt

  state.editedAt = now

  if (!isFirst) return

  try {
    ifNobodyElse(saved, () => {
      if (isCurrent(saved)) job.station.announce()
    })
  } catch {
    // An error here would end the exchange of every job. The one that follows the edit meets it again and reports it.
  }
}

function isTime({ editedAt, checkedAt, hurryUntil }: Watched): boolean {
  const now = Date.now()
  const isTyping = now - editedAt < QUIET_MS && now - checkedAt < LONGEST_WAIT_MS
  const hasNothingNew = editedAt < checkedAt && now - checkedAt < POLL_MS && now > hurryUntil

  return !isTyping && !hasNothingNew
}

function exchangeAndTell(state: Watched): void {
  const { saved } = state
  let news: News | undefined
  try {
    news = exchange(state)
  } catch (error) {
    const { message } = error as Error
    news = { text: `error: ${message}`, conflicts: [], isUnreachable: false }
    noteFailure(saved, message)
  }

  // A command is at work on this job.
  if (!news) return

  state.checkedAt = Date.now()

  // The job ended meanwhile, and its station is being emptied.
  if (!isCurrent(saved)) return

  // An error here must not end the thread, which would stop the exchange.
  state
    .noteSilence(news.isUnreachable)
    .catch((error: Error) => console.error(plain(`${saved.station}: ${error.message}`)))

  if (news.text === state.shown) return

  if (news.conflicts.length) {
    notify(
      saved.station,
      `Conflict on ${saved.station}`,
      `${news.conflicts.join(', ')}. Run: altrove sync ${saved.mac}`,
      saved.mac
    )
  }

  // The details of a conflict are indented. `altrove sync` shows them, and the log needs one line.
  const summary = news.text.replace(/\n( .*)?$/gm, '')
  console.info(
    plain(`${new Date().toTimeString().slice(0, 8)}  ${basename(saved.mac)}: ${summary}`)
  )

  state.shown = news.text
}

interface News {
  text: string
  /** The repositories that have one. */
  conflicts: string[]
  isUnreachable: boolean
}

function exchange(state: Watched): News | undefined {
  const { saved, job, edited } = state

  // File events can be missed, for example while the Mac sleeps.
  const now = Date.now()
  const isFull = now - state.fullCheckAt > FULL_CHECK_MS

  noticeGit(state)

  const results = ifNobodyElse(saved, () =>
    isCurrent(saved) ? sync(job, isFull ? undefined : new Set(edited)) : undefined
  )
  if (!results) return undefined

  const states = Object.entries(results).map(([name, result]) => ({ name, state: result.state }))
  if (states.some((one) => one.state === 'to-mac' || one.state === 'merged')) {
    state.wroteAt = Date.now()
  }

  for (const one of states) {
    if (one.state !== 'waiting' && one.state !== 'conflict') edited.delete(one.name)
  }

  // Every answer but this one means that no agent is at work.
  if (states.every((one) => one.state !== 'waiting')) state.hurryUntil = 0

  follow(state)

  if (isFull && states.every((one) => one.state !== 'waiting')) state.fullCheckAt = now

  noteResults(saved, results, false)

  const outcomes = outcomesOf(saved, results)
  const conflicts = outcomes.filter((outcome) => outcome.state === 'conflict')

  return {
    text: summaryOf(outcomes),
    conflicts: conflicts.map(({ name }) => name),
    isUnreachable: Object.values(results).some(
      (result) => result.state === 'waiting' && result.isUnreachable
    ),
  }
}

/** Commits, `git add` and branch changes leave no trace in the worktree, only in these files. */
function noticeGit({ saved, edited, gitFiles }: Watched): void {
  for (const { name, mac } of saved.repos) {
    if (!existsSync(mac)) continue

    const { files, seen } = gitFiles.get(name) ?? { files: filesOfGit(mac), seen: '' }
    const now = files.map((file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs).join()
    if (now !== seen) edited.add(name)
    gitFiles.set(name, { files, seen: now })
  }
}

function filesOfGit(mac: string): string[] {
  return ['HEAD', 'index', 'logs/HEAD'].map((file) =>
    line(mac, ['rev-parse', '--path-format=absolute', '--git-path', file])
  )
}
