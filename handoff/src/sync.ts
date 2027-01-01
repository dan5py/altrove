import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { applySnapshot, mergeSnapshots, WITHOUT_DOWNLOADS } from './apply.ts'
import { commitOf, git, hasBranchLike, line } from './git.ts'
import { fetchRefs, LARGEST_ANSWER, LARGEST_OFFER, pack, unpack } from './parcel.ts'
import { checkRelease, NotReady, readSnapshot, record, takeSnapshot } from './snapshot.ts'
import type { Snapshot } from './snapshot.ts'
import { idOf, isUnavailable } from './station.ts'
import type { Agent, Change, Found, Station, Unavailable } from './station.ts'

/** One repository of a job: a worktree on the Mac and a folder on the station. */
export interface Repo {
  /** Names the refs, so several stations can share one repository on the Mac. */
  name: string
  mac: string
  folder: string
}

export interface Job {
  station: Station
  repos: Repo[]
  /** The last exchange, before the station is emptied. */
  releasing?: boolean
}

export type RepoResult =
  | { state: 'aligned' | 'to-mac' | 'to-station' | 'merged' }
  | { state: 'waiting'; reason: string; agent?: Agent | undefined; isUnreachable?: boolean }
  | {
      state: 'conflict'
      kind: 'history' | 'files' | 'would-overwrite' | 'branch'
      paths: string[]
      theirs: string
    }

export type JobResult = Record<string, RepoResult>

function ref(repo: Repo, kind: 'last' | 'incoming' | 'outgoing' | 'before') {
  return `refs/altrove/${repo.name}/${kind}`
}

/**
 * Creates the worktree on the Mac for a branch that the station has just started at `commit`. Both sides are
 * then in a state the Mac can work out by itself, so nothing has to come back from the station.
 */
export function adopt(repo: Repo, source: string, branch: string, commit: string): void {
  const exists = commitOf(source, `refs/heads/${branch}`)
  git(source, [
    'worktree',
    'add',
    '--quiet',
    ...(exists ? [repo.mac, branch] : ['--no-track', '-b', branch, repo.mac, commit]),
  ])

  // Of an earlier job with the same name.
  for (const old of line(source, ['for-each-ref', '--format=%(refname)', branchRef(repo, '')])
    .split('\n')
    .filter(Boolean)) {
    git(source, ['update-ref', '-d', old])
  }

  const tree = line(source, ['rev-parse', `${commit}^{tree}`])
  agree(repo, record(repo.mac, { branch, head: commit, index: tree, files: tree }))
}

/** Brings back a worktree that he deleted, as it was at the last exchange. */
export function restore(repo: Repo, source: string): void {
  const last = readSnapshot(source, ref(repo, 'last'))
  keepStaged(repo, source, last)

  // Only this one: `prune` would also forget the worktrees that are on a disk that is not connected now.
  git(source, ['worktree', 'remove', repo.mac], { ok: [0, 128] })

  if (!last.branch) throw new Error(`Cannot restore ${repo.mac}: it had no branch`)

  const here = commitOf(source, `refs/heads/${last.branch}`)
  if (here && here !== last.head) {
    throw new Error(
      `Cannot restore ${repo.mac}: branch ${last.branch} has changed since\nRename it, then try again: git -C ${source} branch -m ${last.branch} ${last.branch}-mine`
    )
  }

  git(
    source,
    [
      'worktree',
      'add',
      '--quiet',
      ...(here ? [repo.mac, last.branch] : ['--no-track', '-b', last.branch, repo.mac, last.head]),
    ],
    { env: WITHOUT_DOWNLOADS }
  )

  const result = applySnapshot(repo.mac, takeSnapshot(repo.mac), last)
  if (!result.done) throw new Error(`Cannot restore ${repo.mac}: ${result.reason}`)
}

/** What he staged after the last exchange is only in the index of the worktree, and Git still has that. */
function keepStaged(repo: Repo, source: string, last: Snapshot): void {
  const store = line(source, ['rev-parse', '--path-format=absolute', '--git-path', 'worktrees'])
  if (!existsSync(store)) return

  const folder = readdirSync(store).find((name) => {
    const file = join(store, name, 'gitdir')
    return existsSync(file) && readFileSync(file, 'utf8').trim() === join(repo.mac, '.git')
  })

  const index = join(store, folder ?? '', 'index')
  if (!folder || !existsSync(index)) return

  const staged = line(source, ['write-tree'], { env: { GIT_INDEX_FILE: index } })
  if (staged === last.index) return

  const kept = `refs/altrove/discarded/${randomUUID()}/${repo.name}`
  const { branch, head } = last
  const { id } = record(source, { branch, head, index: staged, files: staged })
  git(source, ['update-ref', kept, id])

  console.error(
    `Staged changes of ${repo.mac} saved in ${kept}\nShow a file: git -C ${source} show ${kept}:<file>`
  )
}

/** One repository at the start of an exchange. */
interface Side {
  repo: Repo
  last: Snapshot
  ours: Snapshot
}

/** What a repository of the station has to become. */
interface Delivery {
  repo: Repo
  theirs: Snapshot
  target: Snapshot
  change: Change
  state: 'to-station' | 'merged'
}

type Conflict = Extract<RepoResult, { state: 'conflict' }>

/**
 * One exchange. Safe to repeat: with nothing to do it changes nothing. A conflict in one repository does not
 * stop the others. With `edited`, the Mac's side of the repositories not in it is taken as unchanged, and both sides
 * look only at the files whose size or times have changed.
 * `settled` ends conflicts in favour of the Mac, for the version of the station that he has seen.
 */
export function sync(
  job: Job,
  edited?: ReadonlySet<string>,
  settled: ReadonlyMap<string, string> = new Map()
): JobResult {
  if (job.releasing) checkRelease(job.repos.map((repo) => repo.mac))

  const { sides, results } = readSides(job, edited)

  // What is already waiting, such as a rebase that is not finished, has not arrived either.
  const isWaiting = Object.keys(results).length > 0
  const isUnsent = isWaiting || sides.some(({ ours, last }) => ours.id !== last.id)

  // A full exchange first reads every file of the station, to know what it has.
  const offers = edited ? offersOf(sides) : new Map<string, string>()

  const answer = job.station.snapshot(
    sides.map(({ repo, last, ours }) => {
      const parcel = offers.get(repo.name)
      const offer = parcel ? { target: ours.id, parcel } : undefined

      return { name: repo.name, folder: repo.folder, last: last.id, offer }
    }),
    {
      unsent: isUnsent,
      held:
        isWaiting ||
        sides.some(({ repo, ours, last }) => ours.id !== last.id && !offers.has(repo.name)),
      quick: !!edited,
      releasing: !!job.releasing,
    }
  )

  // Before anything that can fail: the merge of an edit that has arrived and is not noted would bring it back after an
  // undo.
  for (const { repo, ours } of sides) {
    if (isUnavailable(answer) || !offers.has(repo.name) || answer[repo.name] !== ours.id) continue

    agree(repo, ours)
    results[repo.name] = { state: 'to-station' }
  }

  const deliveries: Delivery[] = []
  for (const side of sides) {
    const { name } = side.repo
    if (results[name]) continue

    const found = isUnavailable(answer) ? answer : answer[name]!
    if (isUnavailable(found)) {
      results[name] = waitingFor(found)
      continue
    }

    const received = receive(job, side, found, settled)
    if ('delivery' in received) deliveries.push(received.delivery)
    else results[name] = received.result
  }

  if (!deliveries.length) return results

  const isStuck =
    isWaiting ||
    sides.some(({ repo, ours, last }) => {
      const result = results[repo.name]
      return ours.id !== last.id && result && !isDelivered(result)
    })

  return { ...results, ...deliver(job, deliveries, isStuck) }
}

const isDelivered = ({ state }: RepoResult) => state === 'aligned' || state === 'to-station'

/** The last offer of each repository. While an agent works the same one goes out every few seconds. */
const packed = new Map<string, { target: string; last: string; parcel: string | undefined }>()

/** The new versions of the Mac, by repository, for the stations that have not changed. */
function offersOf(sides: Side[]): Map<string, string> {
  const offers = new Map<string, string>()
  for (const { repo, last, ours } of sides) {
    if (ours.id === last.id) continue

    let offer = packed.get(repo.mac)
    if (offer?.target !== ours.id || offer.last !== last.id) {
      const incoming = ref(repo, 'incoming')
      git(repo.mac, ['update-ref', incoming, ours.id])

      offer = {
        target: ours.id,
        last: last.id,
        parcel: pack(repo.mac, incoming, last.id, LARGEST_OFFER),
      }

      packed.set(repo.mac, offer)
    }

    if (offer.parcel) offers.set(repo.name, offer.parcel)
  }

  return offers
}

/** The Mac's side of each repository. The ones that are not ready already have their result. */
function readSides(job: Job, edited: ReadonlySet<string> | undefined) {
  const sides: Side[] = []
  const results: JobResult = {}
  for (const repo of job.repos) {
    if (!existsSync(repo.mac)) continue
    try {
      const last = agreed(repo)
      const isUnchanged = edited && !edited.has(repo.name)
      sides.push({
        repo,
        last,
        ours: isUnchanged ? last : takeSnapshot(repo.mac, last, { quick: !!edited }),
      })
    } catch (error) {
      if (!(error instanceof NotReady)) throw error
      results[repo.name] = { state: 'waiting', reason: error.message }
    }
  }

  return { sides, results }
}

/** Brings the station's version to the Mac. Gives the result, or what the station still has to take. */
function receive(
  job: Job,
  side: Side,
  found: Found,
  settled: ReadonlyMap<string, string>
): { result: RepoResult } | { delivery: Delivery } {
  const { repo, last, ours } = side
  const id = idOf(found)
  if (id === ours.id) {
    if (ours.id !== last.id) agree(repo, ours)
    return { result: { state: 'aligned' } }
  }

  const theirs = id === last.id ? last : fetchSnapshot(job, repo, id, found)
  const next = combine(side, theirs, settled.get(repo.name) === theirs.id)
  if (next.state === 'conflict') return { result: next }

  const { state, target } = next
  if (ours.id !== target.id) {
    if (target.branch !== ours.branch && isOfUser(repo, target.branch)) {
      return { result: refused({ reason: 'branch', paths: [target.branch] }, theirs) }
    }

    git(repo.mac, ['update-ref', ref(repo, 'before'), ours.id])

    const result = applySnapshot(repo.mac, ours, target, last)
    if (!result.done) return { result: refused(result, theirs) }
  }

  // From here the Mac holds everything in `theirs`. If a later step fails, a merge that started from an older state
  // would see the same changes on both sides.
  if (state !== 'to-station') agree(repo, theirs)
  if (state === 'to-mac') return { result: { state } }

  const { name, folder } = repo
  const parcel = send(job, repo, target, theirs)
  const change = { name, folder, last: last.id, current: theirs.id, target: target.id, parcel }

  return { delivery: { repo, theirs, target, state, change } }
}

/** Prepares what the station needs to have `target`. If it is too large, pushes it and gives nothing. */
function send(job: Job, repo: Repo, target: Snapshot, theirs: Snapshot): string | undefined {
  const incoming = ref(repo, 'incoming')
  git(repo.mac, ['update-ref', incoming, target.id])

  const parcel = pack(repo.mac, incoming, theirs.id, LARGEST_ANSWER)
  if (!parcel) {
    const to = job.station.url(repo.folder)
    git(repo.mac, ['push', '--quiet', '--no-verify', to, `+${target.id}:${incoming}`])
  }

  return parcel
}

/** The state that both sides have to reach, and which of them has to move. */
function combine(
  { repo, last, ours }: Side,
  theirs: Snapshot,
  settle: boolean
): Conflict | { state: 'to-mac' | 'to-station' | 'merged'; target: Snapshot } {
  if (theirs.id === last.id) return { state: 'to-station', target: ours }
  if (ours.id === last.id) return { state: 'to-mac', target: theirs }

  if (settle && theirs.head !== last.head && ours.head !== last.head) keepCommits(repo, theirs)

  const result = mergeSnapshots(repo.mac, { last, ours, theirs }, settle)
  if ('conflict' in result) {
    return { state: 'conflict', kind: result.conflict, paths: result.paths, theirs: theirs.id }
  }

  return { state: 'merged', target: record(repo.mac, result.merged) }
}

function deliver(job: Job, deliveries: Delivery[], isStuck: boolean): JobResult {
  const answer = job.station.apply(
    deliveries.map(({ change }) => change),
    isStuck,
    !!job.releasing
  )

  const results: JobResult = {}
  for (const { repo, theirs, target, state } of deliveries) {
    const result = isUnavailable(answer) ? answer : answer[repo.name]!
    if (isUnavailable(result)) results[repo.name] = waitingFor(result)
    else if (result.done) {
      agree(repo, target)
      results[repo.name] = { state }
    } else results[repo.name] = refused(result, theirs)
  }

  return results
}

function waitingFor({ unavailable, agent, isUnreachable }: Unavailable): RepoResult {
  return {
    state: 'waiting',
    reason: unavailable,
    agent,
    isUnreachable: !!isUnreachable,
  }
}

/** The Mac's commits win a conflict, so the station's get a branch of their own, which can be there from an earlier try. */
function keepCommits({ mac }: Repo, theirs: Snapshot): void {
  const name = `${theirs.branch || 'agent'}-agent-${theirs.head.slice(0, 7)}`
  for (let attempt = 1; ; attempt++) {
    const branch = attempt === 1 ? name : `${name}-${attempt}`
    const taken = commitOf(mac, `refs/heads/${branch}`)
    if (!taken) git(mac, ['branch', '--no-track', branch, theirs.head])
    if (!taken || taken === theirs.head) return
  }
}

function refused(
  result: { reason: 'changed-meanwhile' | 'would-overwrite' | 'branch'; paths: string[] },
  theirs: Snapshot
): RepoResult {
  return result.reason === 'changed-meanwhile'
    ? { state: 'waiting', reason: 'files changed during the sync' }
    : { state: 'conflict', kind: result.reason, paths: result.paths, theirs: theirs.id }
}

function fetchSnapshot(job: Job, repo: Repo, id: string, found: Found): Snapshot {
  const outgoing = ref(repo, 'outgoing')
  const incoming = ref(repo, 'incoming')
  if (typeof found === 'object') unpack(repo.mac, found.parcel, outgoing, incoming)
  else fetchRefs(repo.mac, job.station.url(repo.folder), `+${outgoing}:${incoming}`)

  const snapshot = readSnapshot(repo.mac, incoming)
  if (snapshot.id !== id) throw new Error('The station changed during the sync')

  return snapshot
}

const cache = new Map<string, Snapshot>()

function agreed(repo: Repo): Snapshot {
  // Another process can move the ref, so only what an id stands for is remembered.
  const id = line(repo.mac, ['rev-parse', ref(repo, 'last')])
  let snapshot = cache.get(id)
  if (!snapshot) cache.set(id, (snapshot = readSnapshot(repo.mac, id)))

  return snapshot
}

function agree(repo: Repo, { id, branch, head }: Snapshot): void {
  const updates = [`update ${ref(repo, 'last')} ${id}`]
  if (branch) updates.push(`update ${branchRef(repo, branch)} ${head}`)

  git(repo.mac, ['update-ref', '--stdin'], { input: `${updates.join('\n')}\n` })
}

/** Remembers a branch of the job. In one word, because Git cannot have `feat` next to `feat/search`. */
function branchRef({ name }: Repo, branch: string): string {
  return `refs/altrove/${name}/branches/${encodeURIComponent(branch)}`
}

/** Whether a branch was on the Mac before the job got to it. A station must not move one of those by itself. */
function isOfUser(repo: Repo, branch: string): boolean {
  if (!branch || commitOf(repo.mac, branchRef(repo, branch))) return false

  return hasBranchLike(repo.mac, branch)
}
