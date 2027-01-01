import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { applySnapshot } from './apply.ts'
import type { ApplyResult } from './apply.ts'
import { heardFromMac, inTurn, isTurnWaiting, turnEnds } from './gate.ts'
import { git } from './git.ts'
import { LARGEST_ANSWER, pack, unpack } from './parcel.ts'
import { ROOT } from './root.ts'
import { checkRelease, readSnapshot, takeSnapshot } from './snapshot.ts'
import { PRIVATE } from './ssh.ts'

/** Why the station, or one of its repositories, cannot take part in an exchange right now. */
export interface Unavailable {
  unavailable: string
  agent?: Agent | undefined
  /** Nothing came back from the station, not even a refusal. */
  isUnreachable?: boolean
}

/** `asking`: its turn goes on only after an answer in T3 Code. */
export type Agent = 'working' | 'asking'

export interface RepoRequest {
  /** Names the refs. */
  name: string
  folder: string
  /** The last state both sides agreed on. */
  last?: string
}

/** The state that a repository of the station has to take. */
export interface Offer {
  target: string
  /** What the station needs to have it. Without it, the Mac has already pushed it. */
  parcel?: string | undefined
}

export interface SnapshotRequest extends RepoRequest {
  /** The Mac's version, for the station to take at once if nothing has changed there since `last`. */
  offer?: Offer | undefined
}

export interface Change extends RepoRequest, Offer {
  current: string
}

/** The state of a repository, or the one that was offered if the station took it. With a parcel, no fetch is needed. */
export type Found = string | { id: string; parcel: string }

export const idOf = (found: Found) => (typeof found === 'string' ? found : found.id)

export interface SnapshotOptions {
  /** The Mac has edits that the station does not have. */
  unsent: boolean
  /** Some of them are not in the offers. */
  held?: boolean
  releasing?: boolean
  /**
   * Trusts the size and times of the files, see `takeSnapshot`, and sends a parcel with what is new. A service that
   * started before an update does not ask for it, and gets the answers that it knows.
   */
  quick?: boolean
}

type ByName<T> = Record<string, T | Unavailable>

/**
 * The station's side of a job. `snapshot` and `apply` check that no turn is running and keep one from starting.
 */
export interface Station {
  /** Where Git on the Mac fetches from and pushes to. */
  url(folder: string): string
  /** Saves the state of each repository under `refs/altrove/<name>/outgoing` and gives the ids. */
  snapshot(repos: SnapshotRequest[], options: SnapshotOptions): ByName<Found> | Unavailable
  /** `unsent` says whether the Mac still has edits that are not in the changes. */
  apply(changes: Change[], unsent: boolean, releasing?: boolean): ByName<ApplyResult> | Unavailable
  /** Tells the station that he has just saved something, before the exchange that carries it. */
  announce(): void
}

export type Activity =
  | { state: 'idle' }
  | { state: 'busy'; reason: string; singleRunningTurn: boolean; agent?: Agent }
  | { state: 'unknown'; reason: string }

type Probe = (workspace: string) => Activity

export type Request =
  | ({ command: 'snapshot'; workspace: string; repos: SnapshotRequest[] } & SnapshotOptions)
  | { command: 'apply'; workspace: string; changes: Change[]; unsent: boolean; releasing?: boolean }
  | { command: 'announce'; workspace: string }

export function isUnavailable(answer: object | string): answer is Unavailable {
  return typeof answer === 'object' && typeof (answer as Unavailable)?.unavailable === 'string'
}

export function blocked(
  workspace: string,
  probe: Probe,
  releasing: boolean
): Unavailable | undefined {
  const activity = probe(workspace)
  if (activity.state === 'unknown') return { unavailable: activity.reason }

  // Only an ordinary exchange can deliver edits to an agent waiting inside its start hook.
  const waiting = isTurnWaiting(workspace)
  if (releasing && waiting) return { unavailable: 'agent waiting for local edits' }
  if (activity.state === 'busy' && (!waiting || !activity.singleRunningTurn || inTurn(workspace))) {
    const { reason, agent } = activity
    return { unavailable: reason, ...(agent ? { agent } : {}) }
  }
}

export function answer(request: Request, probe: Probe): ByName<Found | ApplyResult> | Unavailable {
  const { workspace } = request
  if (request.command !== 'apply') {
    heardFromMac(workspace, request.command === 'announce' || request.unsent)
  }

  if (request.command === 'announce') return {}

  const stop = blocked(workspace, probe, !!request.releasing)
  if (stop) return stop

  // A turn that was interrupted or crashed never reported its end.
  turnEnds(workspace)

  if (request.command === 'snapshot' && request.releasing) {
    try {
      checkRelease(request.repos.map((repo) => repo.folder))
    } catch (error) {
      return { unavailable: (error as Error).message }
    }
  }

  return request.command === 'apply' ? applyAll(request) : snapshotAll(request)
}

function applyAll({ workspace, changes, unsent }: Extract<Request, { command: 'apply' }>) {
  const results = forEach(changes, applyHere)
  const all = Object.values(results).every((result) => !isUnavailable(result) && result.done)
  heardFromMac(workspace, unsent || !all)

  return results
}

function snapshotAll(request: Extract<Request, { command: 'snapshot' }>): ByName<Found> {
  const { workspace, repos, held } = request
  const results = forEach(repos, (repo) => takeOffer(repo) ?? snapshotHere(repo, !!request.quick))

  const offered = repos.filter(({ offer }) => offer)
  if (offered.length) {
    const all = offered.every(({ name, offer }) => {
      const result = results[name]!
      return !isUnavailable(result) && idOf(result) === offer!.target
    })
    heardFromMac(workspace, !!held || !all)
  }

  return results
}

/**
 * Does the same for each repository. An error in one must not hide what happened in the others: the Mac would send
 * again an edit that has arrived, and see its next version as a conflict.
 */
function forEach<Asked extends RepoRequest, T>(repos: Asked[], act: (repo: Asked) => T): ByName<T> {
  const results: ByName<T> = {}
  for (const repo of repos) {
    try {
      results[repo.name] = act(repo)
    } catch (error) {
      results[repo.name] = { unavailable: (error as Error).message }
    }
  }

  return results
}

function lastOf({ folder, name, last }: RepoRequest) {
  // At the first exchange the station does not have it: the Mac worked it out by itself.
  if (
    !last ||
    git(folder, ['cat-file', '-e', `${last}^{commit}`], { ok: [0, 1, 128] }).code !== 0
  ) {
    return undefined
  }

  git(folder, ['update-ref', `refs/altrove/${name}/last`, last])

  return readSnapshot(folder, last)
}

function snapshotHere(repo: RepoRequest, quick: boolean): Found {
  const last = lastOf(repo)
  const { id } = takeSnapshot(repo.folder, last, { quick })
  const outgoing = `refs/altrove/${repo.name}/outgoing`
  git(repo.folder, ['update-ref', outgoing, id])

  const parcel =
    quick && last && last.id !== id
      ? pack(repo.folder, outgoing, last.id, LARGEST_ANSWER)
      : undefined

  return parcel ? { id, parcel } : id
}

/** Takes the Mac's version if this side is still at `last`. If not, nothing changes and the two have to be merged. */
function takeOffer({ offer, last, ...repo }: SnapshotRequest): string | undefined {
  if (!offer || !last || !lastOf({ ...repo, last })) return undefined

  return applyHere({ ...repo, last, current: last, ...offer }).done ? offer.target : undefined
}

function applyHere(change: Change): ApplyResult {
  const { name, folder, current, target, parcel } = change
  if (parcel) {
    unpack(folder, parcel, `refs/altrove/${name}/incoming`, `refs/altrove/${name}/incoming`)
  }

  return applySnapshot(
    folder,
    readSnapshot(folder, current),
    readSnapshot(folder, target),
    lastOf(change)
  )
}

export function localStation(
  workspace: string,
  whyBusy: (workspace: string) => string | undefined
): Station {
  const probe: Probe = (folder) => {
    const reason = whyBusy(folder)
    return reason ? { state: 'busy', reason, singleRunningTurn: true } : { state: 'idle' }
  }

  return {
    url: (folder) => folder,
    snapshot: (repos, options) =>
      answer({ command: 'snapshot', workspace, repos, ...options }, probe) as ByName<Found>,
    apply: (changes, unsent, releasing) =>
      answer(
        { command: 'apply', workspace, changes, unsent, releasing },
        probe
      ) as ByName<ApplyResult>,
    announce: () => void answer({ command: 'announce', workspace }, probe),
  }
}

const CODE = '.local/share/altrove/handoff'

/** Exit code of a station without this version of the code: it is new, was reset, or is behind. */
const NOT_INSTALLED = 90

/** Exit code of `flock` when somebody else keeps the folder. */
const LOCKED = 91

// The Node of the image. The first one in PATH can be the version of the project, too old to run this code.
const NODE = '/usr/local/bin/node --disable-warning=ExperimentalWarning'

/** The sources, also in the package: the Node of a station runs them as they are. */
const HERE = join(ROOT, 'handoff/src')

// Read every time, because the background service sends the files as they are now and not as they were when it started.
function currentVersion() {
  return createHash('sha256')
    .update(
      readdirSync(HERE)
        .toSorted()
        .map((file) => readFileSync(join(HERE, file), 'utf8'))
        .join('\0')
    )
    .digest('hex')
    .slice(0, 16)
}

/**
 * Follows the ends of the turns of a job, with a line on the output for each. It closes by itself if the connection
 * drops or if the station does not have this code yet, which the next exchange copies there.
 */
export function followTurns(host: string, workspace: string): ChildProcess {
  const command = `exec ${NODE} ~/${CODE}/turn-watch.ts ${quote(workspace)}`

  return spawn('ssh', [...PRIVATE, '-o', 'ConnectTimeout=5', host, command], {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
}

/** Without what a terminal would obey. */
export function printable(text: string): string {
  // oxlint-disable-next-line no-control-regex -- they are what it looks for.
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '?')
}

/** A station reached over SSH. `host` is an alias in the SSH configuration. */
export function sshStation(host: string, workspace: string): Station {
  const ssh = (command: string, input?: string | Buffer) => {
    const run = spawnSync('ssh', [...PRIVATE, '-o', 'ConnectTimeout=5', host, command], {
      input,
      timeout: 60_000,
      maxBuffer: 256 * 1024 * 1024,
    })
    if ((run.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
      return { code: 255, out: '', err: 'no answer in 60 seconds' }
    }

    if (run.error) throw run.error

    return { code: run.status, out: run.stdout.toString(), err: run.stderr.toString().trim() }
  }

  /** Copies this code to the station and adds the turn hook to its agents. */
  const install = (version: string) => {
    const files = spawnSync('tar', ['--no-xattrs', '-cf', '-', '-C', HERE, '.'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    }).stdout

    return ssh(
      `mkdir -p ~/${CODE} && tar -xf - -C ~/${CODE} && bash -lc '${NODE} ~/${CODE}/install-hooks.ts' && echo ${version} > ~/${CODE}/version`,
      files
    )
  }

  const ask = <T>(request: Request): ByName<T> | Unavailable => {
    const version = currentVersion()

    // The lock on the folder is the one a new turn has to take before it starts.
    const send = () =>
      ssh(
        `[ "$(cat ~/${CODE}/version 2>/dev/null)" = ${version} ] || exit ${NOT_INSTALLED}; bash -lc 'flock -w 20 -E ${LOCKED} "$0" ${NODE} ~/${CODE}/station-side.ts' ${quote(workspace)}`,
        JSON.stringify(request)
      )

    let run = send()
    if (run.code === NOT_INSTALLED) {
      const installed = install(version)
      if (installed.err) console.error(`${host}: ${printable(installed.err)}`)
      run = installed.code === 0 ? send() : installed
    }

    if (run.code === 255) {
      return { unavailable: `${host} unreachable: ${run.err}`, isUnreachable: true }
    }

    if (run.code === LOCKED) {
      return { unavailable: 'an agent is starting, or another sync is running' }
    }

    if (run.code !== 0) throw new Error(`${host}: ${run.err || `exit ${run.code}`}`)

    return readAnswer(run.out)
  }

  return {
    url: (folder) => `${host}:${folder}`,
    snapshot: (repos, options) => ask<Found>({ command: 'snapshot', workspace, repos, ...options }),
    apply: (changes, unsent, releasing) =>
      ask<ApplyResult>({ command: 'apply', workspace, changes, unsent, releasing }),
    announce: () => void ask({ command: 'announce', workspace }),
  }
}

const REASONS = ['changed-meanwhile', 'would-overwrite', 'branch']

/** Whoever is root there can answer anything, and a refusal is shown to the user. */
function readAnswer<T>(text: string): ByName<T> | Unavailable {
  const said = JSON.parse(text)
  if (Object.values(said).every(isSound)) return said

  throw new Error('Invalid answer from the station')
}

function isSound(one: unknown): boolean {
  if (typeof one === 'string') return true
  if (typeof one !== 'object' || !one) return false

  const { done, reason, paths: files } = one as { done?: unknown; reason?: string; paths?: unknown }
  if (done !== false) return true
  if (!reason || !REASONS.includes(reason) || !Array.isArray(files)) return false

  return files.every((file) => typeof file === 'string')
}

export const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
