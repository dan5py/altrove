// Turns "Add to another machine" of T3 Code into a job, when the machine is a free station. `watch.ts` runs it
// as a process of its own: a job that starts here is found interrupted if this process ends.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'

import { ROOT } from '../handoff/src/root.ts'
import { PRIVATE } from '../handoff/src/ssh.ts'
import { quote } from '../handoff/src/station.ts'
import { askBranch, notify } from './desktop.ts'
import type { BranchQuestion } from './desktop.ts'
import { endJob } from './end-job.ts'
import { load } from './jobs.ts'
import type { SavedJob } from './jobs.ts'
import { plain } from './layout.ts'
import { groupOf, look } from './placement.ts'
import { asProblem, Problem } from './problem.ts'
import {
  branchesFor,
  checkBranch,
  checkGroup,
  checkWorkspace,
  groupOfRepository,
  repositoryAt,
  startOf,
} from './project.ts'
import type { Project } from './project.ts'
import { onStation } from './run.ts'
import { startJob } from './start-job.ts'
import { folderInT3 } from './t3.ts'
import { launch } from './workspace.ts'

const LISTENER = readFileSync(join(ROOT, 'handoff/src/clone-listener.sh'), 'utf8')

/** The station gives up after 40 seconds without a line. */
const HEARTBEAT_MS = 10_000

/** How often the nodes are asked which stations are free: soon if one is about to be, because its job has just ended. */
const LOOK_MS = 60_000
const LOOK_SOON_MS = 2_000

const Request = z.object({
  url: z.string(),
  folder: z.string(),
  pid: z.number().int(),
  /** The one of this computer: others can listen on the same station. */
  listener: z.number().int(),
})

type Request = z.output<typeof Request>

/** The stations with a connection, and how to close it. */
const listening = new Map<string, () => void>()

/** The stations whose clone is being answered. */
const answering = new Set<string>()

let lookAt = 0

await listenToFreeStations()

async function listenToFreeStations(): Promise<never> {
  let busy = new Set<string>()

  for (;;) {
    const before = busy
    busy = new Set(load().map(({ station }) => station))

    for (const [station, close] of listening) {
      if (busy.has(station) && !answering.has(station)) close()
    }

    const hasEnded = [...before].some((station) => !busy.has(station))
    if (hasEnded || Date.now() > lookAt) {
      // Before the nodes answer, because a connection that ends meanwhile asks for an earlier look.
      lookAt = Date.now() + LOOK_MS
      if (await connectToFree(busy)) lookSoon()
    }

    await sleep(500)
  }
}

function lookSoon(): void {
  lookAt = Math.min(lookAt, Date.now() + LOOK_SOON_MS)
}

/** Says whether to look again soon. */
async function connectToFree(busy: Set<string>): Promise<boolean> {
  const { placed } = await look().catch((error: unknown) => {
    if (asProblem(error).code === 'NO_NODE') return { placed: [] }
    throw error
  })

  const idle = placed.map(({ station }) => station).filter(({ name }) => !busy.has(name))

  for (const { name, state, running } of idle) {
    // On hold, or with a job of another computer: T3 has to clone there by itself.
    if (state === 'used' && !answering.has(name)) listening.get(name)?.()
    if (state === 'clean' && running && !listening.has(name) && !answering.has(name)) listen(name)
  }

  return idle.some(({ state }) => state === 'cleaning')
}

function listen(station: string): void {
  const child = spawn(
    'ssh',
    [
      ...PRIVATE,
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=2',
      station,
      `exec bash -c ${quote(LISTENER)}`,
    ],
    { stdio: ['pipe', 'pipe', 'ignore'] }
  )

  const heartbeat = setInterval(() => child.stdin.write('\n'), HEARTBEAT_MS)
  let ended = new AbortController()
  const startedAt = Date.now()

  listening.set(station, () => child.stdin.end())

  child
    .on('error', () => {})
    .on('close', () => {
      clearInterval(heartbeat)
      listening.delete(station)

      // One that is refused at once would be tried again without a pause.
      if (Date.now() - startedAt > LOOK_SOON_MS) lookSoon()
      ended.abort()
    })

  // The connection can end while a line is being written.
  child.stdin.on('error', () => {})

  createInterface(child.stdout).on('line', (text) => {
    if (text === 'gone') {
      ended.abort()
      return
    }

    // T3 asks for one at a time. More would fill the screen with windows.
    if (answering.has(station)) return

    ended = new AbortController()
    answering.add(station)
    child.stdin.write('accepted\n')

    void answer(station, text, ended.signal)
      .catch((error: Error) => console.error(plain(`${station}: ${error.message}`)))
      .finally(() => {
        answering.delete(station)

        // On the same connection, because the user can retry at once. If there is a job now, the connection ends.
        child.stdin.write('next\n')
        lookSoon()
      })
  })
}

/** Asks for the branch, starts the job and reports the outcome to T3 as the result of its clone. */
async function answer(station: string, text: string, ended: AbortSignal): Promise<void> {
  const request = Request.parse(JSON.parse(text))
  let job: SavedJob | undefined
  let isConfirmed = false
  try {
    const asked = await askUntilValid(projectFor(request, station), station, ended)
    if (!asked) return

    isConfirmed = true
    job = await startAsked(station, asked, ended)
  } catch (error) {
    const { message } = asProblem(error)
    console.error(plain(`${station}: job from T3 Code not started: ${message}`))

    const reached = await tell(station, request, `1\n${forT3(message)}`)

    // Before that, a station could write on the screen without anybody having asked for a job.
    if (reached === 'emptied' && isConfirmed) {
      notify(station, `Could not start the job on ${station}`, plain(message))
    }

    return
  }

  await finish(job, request)
}

/** On one line that does not look like an error of Git or SSH: after those, T3 clones again over the other protocol. */
function forT3(message: string): string {
  return `Altrove: ${message}`
    .replaceAll(homedir(), '~')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/permission denied/gi, 'Access denied')
    .replace(/host key verification/gi, 'Host key check')
}

function projectFor({ url, folder }: Request, station: string): Project {
  // First what does not depend on this computer, or a wrong folder would tell whether the project is here.
  checkWorkspace(folder)

  const project = repositoryAt(folderInT3(url), folder)
  checkGroup(project, station)

  return project
}

interface Asked {
  project: Project
  branch: string
}

async function startAsked(
  station: string,
  { project, branch }: Asked,
  ended: AbortSignal
): Promise<SavedJob> {
  const { job } = await startJob({
    project,
    fromT3: true,
    cancelled: ended,
    branch,
    on: station,
    bases: [],
    only: [],
  })

  console.info(`${station}: started ${branch} from T3 Code`)

  return job
}

/** Asks until the branch can have a job. Gives nothing if T3 stopped waiting, or the project with the base that was chosen. */
async function askUntilValid(
  project: Project,
  station: string,
  ended: AbortSignal
): Promise<Asked | undefined> {
  const repo = project.repos[0]!

  // A station can ask without the user, and the answer of the first time also ties the project to its group.
  const group = groupOfRepository(project) === undefined ? groupOf(station) : undefined
  let refused: BranchQuestion['refused']

  for (;;) {
    const question = { station, folder: project.folder, group, ...branchesFor(repo), refused }
    const answered = await askBranch(question, ended)
    if (ended.aborted) return undefined
    if (!answered) throw new Problem('CANCELLED', 'Canceled locally')

    const { branch } = answered
    const chosen = { ...repo, base: answered.base ?? repo.base }
    try {
      // Before the station is touched: a job that fails later empties it, and T3 there stops before it can say why.
      checkBranch(project, branch)
      await startOf(chosen, branch)

      return ended.aborted ? undefined : { project: { ...project, repos: [chosen] }, branch }
    } catch (error) {
      const { code, message } = asProblem(error)
      if (!['BAD_BRANCH', 'BRANCH_IN_USE', 'NO_BASE'].includes(code)) throw error

      refused = { ...answered, why: message }
    }
  }
}

/** The job stays only if T3 took it: after a clone that was cancelled or failed, T3 deletes the folder on the station. */
async function finish(job: SavedJob, request: Request): Promise<void> {
  const { station } = job
  const reached = await tell(station, request, '0')
  if (reached !== 'gone') {
    await launch(job).catch((error: Error) =>
      console.error(plain(`${station}: dependencies not installed: ${error.message}`))
    )
  }

  if (reached === 'told') return

  if (reached === 'emptied') {
    // The project needed another image. T3 has restarted there and no longer knows about the clone.
    notify(
      station,
      `${station} is ready`,
      'Job started. Any files selected in T3 Code were not copied'
    )
    return
  }

  if (reached === 'unknown') {
    notify(station, `Check ${station}`, 'Job started. T3 Code may show a failed clone')
    return
  }

  try {
    const left = await takeBack(station)

    console.info(`${station}: canceled in T3 Code`)
    if (left.length) notify(station, `Job on ${station} canceled`, left.join('\n'))
  } catch (error) {
    notify(
      station,
      `Could not end the job on ${station}`,
      `Canceled in T3 Code: ${asProblem(error).message}`
    )
  }
}

/** Tries again for a while, because T3 can still be deleting the folder on the station. */
async function takeBack(station: string): Promise<string[]> {
  for (let tries = 1; ; tries++) {
    try {
      return (await endJob(station, false)).notes
    } catch (error) {
      if (tries === 5) throw error
      await sleep(2_000)
    }
  }
}

/**
 * `gone`: T3 no longer waits for this clone, or stopped it at the last moment. `emptied`: the station was reset, and
 * its T3 has forgotten the clone.
 */
type Reached = 'told' | 'gone' | 'emptied' | 'unknown'

/** Writes how the clone ended, for the `git` that T3 waits for, and checks that T3 took it. */
async function tell(
  station: string,
  { pid, folder, listener }: Request,
  result: string
): Promise<Reached> {
  // After a cancel T3 deletes the folder, which takes a moment.
  const [settle, isKept] =
    result === '0' ? ['sleep 1', `[ -d ${quote(folder)}/.git ]`] : ['', 'true']

  const script = `box=/tmp/altrove-clone-${listener}
    [ -e $box-seen ] || { echo emptied; exit; }
    if [ "$(cat $box/pid 2>/dev/null)" = ${pid} ]; then
      printf '%s\\n' ${quote(result)} > $box/new && mv $box/new $box/result
      for _ in $(seq 50); do kill -0 ${pid} 2>/dev/null || break; sleep 0.1; done
    fi
    ${settle}
    [ "$(cat $box-taken 2>/dev/null)" = ${pid} ] && ${isKept} && echo told || echo gone`

  // While the network is down, T3 on this computer cannot reach the station either.
  for (let tries = 1; tries <= 100; tries++) {
    try {
      return (await onStation(station, script)) as Reached
    } catch (error) {
      console.error(plain(`${station}: cannot answer T3 Code: ${(error as Error).message}`))
      await sleep(3_000)
    }
  }

  return 'unknown'
}
