import { existsSync } from 'node:fs'
import { execa } from 'execa'
import { z } from 'zod'

import { git } from '../handoff/src/git.ts'
import { quote } from '../handoff/src/station.ts'
import { nodes } from './config.ts'
import type { Node } from './config.ts'
import { isAlive, load } from './jobs.ts'
import type { SavedJob } from './jobs.ts'
import {
  addSshAlias,
  createOn,
  hasAlias,
  isAliasOf,
  Limits,
  order,
  removeSshAlias,
  resizeOn,
} from './node.ts'
import type { StationInfo, Wanted } from './node.ts'
import { groupOf, look, place } from './placement.ts'
import type { Placed } from './placement.ts'
import { Problem } from './problem.ts'
import { onStation } from './run.ts'
import { serviceRunning } from './service.ts'

const StationLine = Limits.extend({
  name: z.string(),
  node: z.string(),
  running: z.boolean(),
  state: z
    .enum(['free', 'busy', 'held', 'starting', 'interrupted', 'emptying', 'unassigned', 'failed'])
    .describe(
      'held: taken with `altrove hold`, without a job. unassigned: not empty, but without a job here. failed: its last reset failed'
    ),
  project: z.string().optional(),
  branches: z.array(z.string()).optional(),
  folder: z.string().optional(),
  startedAt: z.string().optional().describe('When the job or the hold started, in UTC'),
  waiting: z
    .string()
    .optional()
    .describe('Why nothing syncs now, such as an agent at work. From the background sync'),
  agent: z
    .enum(['working', 'asking'])
    .optional()
    .describe('asking: the agent is waiting for an answer in T3 Code'),
  syncFailed: z.boolean().optional().describe('The last sync ended with the error in `waiting`'),
  install: z
    .enum(['running', 'failed'])
    .optional()
    .describe('The dependencies. If it failed, `altrove wait` shows the log'),
  uncommitted: z.number().optional().describe('Local files with uncommitted changes'),
  conflicts: z
    .array(z.string())
    .optional()
    .describe('Local folders of the repos that no longer sync, until their conflict is resolved'),
})

export const StationList = z.object({
  stations: z.array(StationLine),
  silent: z.array(z.string()).describe('Unreachable nodes, and why'),
  syncing: z.boolean().describe('Whether background sync is running'),
})

export type StationLine = z.output<typeof StationLine>

/** `withResources` adds the cores, memory and disk that each station can use. */
export async function listStations(withResources = false): Promise<z.output<typeof StationList>> {
  const [{ placed, silent }, syncing] = await Promise.all([look(), serviceRunning()])
  const jobs = load()

  const stations = placed.map(({ node, station }) => {
    const { name, running, cpus, memory, disk } = station
    const resources = withResources ? { cpus, memory, disk } : {}
    const job = jobs.find((candidate) => candidate.station === name)

    const work = job ? workOf(job, syncing) : withoutJob(station)

    return { name, node, running, ...resources, ...work }
  })

  return { stations, silent, syncing }
}

type Work = Omit<StationLine, 'name' | 'node' | 'running' | keyof Limits>

function withoutJob({ state, held, heldSince }: StationInfo): Work {
  if (held) return { state: 'held', startedAt: heldSince ?? undefined }

  const states = {
    clean: 'free',
    cleaning: 'emptying',
    used: 'unassigned',
    failed: 'failed',
  } as const

  return { state: states[state] }
}

function workOf(job: SavedJob, syncing: boolean): Work {
  const { project, starting, finishing, mac, repos, startedAt, install } = job
  const { waiting, agent, syncFailed } = job
  if (starting) return { state: isAlive(starting) ? 'starting' : 'interrupted', project, startedAt }
  if (finishing) return { state: 'emptying', project, startedAt }

  const branches = [...new Set(repos.map(branchOf))]
  const conflicts = repos.filter(({ conflict }) => conflict).map((repo) => repo.mac)

  return {
    state: 'busy',
    project,
    branches,
    folder: mac,
    startedAt,
    // Only the background sync takes it back.
    ...(waiting && syncing ? { waiting, agent, syncFailed } : {}),
    ...(install && install !== 'done' ? { install } : {}),
    uncommitted: repos.reduce((sum, repo) => sum + uncommittedIn(repo.mac), 0),
    ...(conflicts.length ? { conflicts } : {}),
  }
}

/** Without the lock on the index: this runs every minute, and would make a command of the user fail. */
function uncommittedIn(mac: string): number {
  if (!existsSync(mac)) return 0

  const args = ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all']

  return git(mac, args, { ok: [0, 128] })
    .out.split('\n')
    .filter(Boolean).length
}

function branchOf({ mac }: SavedJob['repos'][number]): string {
  if (!existsSync(mac)) return 'missing folder'

  return git(mac, ['branch', '--show-current'], { ok: [0, 128] }).out.trim() || 'detached HEAD'
}

/**
 * Creates a station on a node, and makes `ssh <name>` work. What is not asked for is as in the last station of its group.
 * Gives the limits it got.
 */
export async function createStation(
  name: string,
  on: string | undefined,
  asked: Wanted
): Promise<Limits> {
  const { placed, silent } = await look()
  checkNotLost(name, placed, silent)

  const model = modelFor(name, placed)
  const node = nodeFor(on ?? model?.node)
  const { ssh } = node
  const elsewhere = placed.find(({ station, ...at }) => station.name === name && at.ssh !== ssh)
  if (elsewhere) {
    throw new Problem('STATION_EXISTS', `Station ${name} already exists on node ${elsewhere.node}`)
  }

  // One that exists keeps what it has: this is also how a lost alias comes back.
  const isNew = !placed.some(({ station }) => station.name === name)

  const wanted = isNew ? { ...limitsOf(model), ...given(asked) } : asked

  const station = await createOn(ssh, name, wanted)
  addSshAlias(station, station.hostKey, ssh)
  await onStation(name, `t3 environment name ${quote(name)}`)

  const { cpus, memory, disk } = station

  return { cpus, memory, disk }
}

/** Another one with this name would take the place of a station whose node is off, and of its job. */
function checkNotLost(name: string, placed: Placed[], silent: string[]): void {
  if (placed.some(({ station }) => station.name === name)) return

  const hasJob = load().some((job) => job.station === name)
  if (!hasJob && !(silent.length && hasAlias(name))) return

  throw new Problem(
    'STATION_LOST',
    [`Station ${name} already exists, but not on a reachable node`, ...silent].join('\n'),
    ['list']
  )
}

/** The station of the same group with the highest number: `work-3` is made like `work-2`. */
function modelFor(name: string, placed: Placed[]): Placed | undefined {
  return placed
    .filter(({ station }) => station.name !== name && groupOf(station.name) === groupOf(name))
    .toSorted((a, b) => numberOf(a.station.name) - numberOf(b.station.name))
    .at(-1)
}

const numberOf = (name: string) => Number(/\d+$/.exec(name)?.[0] ?? 0)

/** Only what `create` can ask for: a limit set by hand can have another unit. */
function limitsOf(model: Placed | undefined): Wanted {
  if (!model) return {}

  const { memory, disk, cpus } = model.station

  return given({
    memory: amountIn(memory, /^(\d+)GiB$/),
    disk: amountIn(disk, /^(\d+)GiB$/),
    cpus: amountIn(cpus, /^(\d+)$/),
  })
}

function amountIn(limit: string | null | undefined, unit: RegExp) {
  return Number(unit.exec(limit ?? '')?.[1]) || undefined
}

function given(wanted: Wanted): Wanted {
  return Object.fromEntries(Object.entries(wanted).filter(([, value]) => value !== undefined))
}

/** Changes the limits of a station, at once and for its next jobs too. Gives all the limits it has now. */
export async function resizeStation(name: string, wanted: Wanted): Promise<Limits> {
  if (!Object.keys(given(wanted)).length) {
    throw new Problem('NOTHING_TO_CHANGE', 'Nothing to change: add --memory, --disk or --cpus')
  }

  const { ssh } = await place(name)
  const { cpus, memory, disk } = await resizeOn(ssh, name, wanted)

  return { cpus, memory, disk }
}

function nodeFor(on: string | undefined): Node {
  const all = nodes()
  const names = Object.keys(all)
  const name = on ?? (names.length === 1 ? names[0]! : undefined)
  const node = name === undefined ? undefined : all[name]
  if (node) return node

  throw new Problem(
    'NODE_NEEDED',
    on === undefined
      ? `Several nodes\nAdd --on ${names.join(' or --on ')}`
      : `No node named ${on}\nNodes: ${names.join(', ')}`
  )
}

/** Keeps a free station for work by hand: no job takes it until `altrove done`. Every computer sees it. */
export async function holdStation(name: string): Promise<void> {
  const { ssh } = await place(name)

  if (load().some((job) => job.station === name)) {
    throw new Problem('HAS_JOB', `Station ${name} has a job`, [`done ${name}`])
  }

  await order(ssh, 'hold', name)
}

/**
 * Removes a free station from its node, and its SSH alias from here. Gives the node, which keeps its sign-ins and
 * conversations.
 */
export async function removeStation(name: string, confirmed: string | undefined): Promise<string> {
  const { ssh, node, station } = await place(name)

  if (load().some((job) => job.station === name)) {
    throw new Problem('HAS_JOB', `Station ${name} has a job`, [`done ${name}`])
  }

  if (confirmed !== name) {
    throw new Problem(
      'NOT_CONFIRMED',
      `Not confirmed: remove ${name} from node ${node}\nSign-ins and conversations stay on the node\nConfirm: altrove remove ${name} --confirm ${name}`
    )
  }

  if (station.state === 'clean' && !station.running) {
    throw new Problem('STOPPED', `Station ${name} is off: unsaved work cannot be checked`, [
      `start ${name}`,
    ])
  }

  await order(ssh, 'remove', name)
  removeSshAlias(name)

  return node
}

/** Makes `ssh <name>` work here for a station that another computer created. */
export async function ensureAlias({ ssh, station }: Placed): Promise<void> {
  if (isAliasOf(station, ssh)) return

  const described = await createOn(ssh, station.name, {})
  addSshAlias(described, described.hostKey, ssh)
}

const Pairing = z.object({ pairUrl: z.string(), credential: z.string() })

export const Invitation = z.object({
  appLink: z
    .string()
    .describe('Opens T3 Code and asks to add the station. Works once, for 15 minutes'),
  link: z.string(),
  address: z.string(),
  code: z.string(),
})

/** Asks a station's T3 to accept one more device. */
export async function invite(
  name: string,
  label: 'device' | 'mac'
): Promise<z.output<typeof Invitation>> {
  const placed = await place(name)
  await ensureAlias(placed)

  const { station } = placed
  const address = `http://${station.address}:${station.t3Port}`

  const answer = await onStation(
    name,
    `t3 auth pairing create --ttl 15m --label ${label} --base-url ${address} --json`
  )

  const { pairUrl, credential } = Pairing.parse(JSON.parse(answer))

  // The station wrote it, and T3 Code is about to open it.
  if (URL.parse(pairUrl)?.origin !== new URL(address).origin) {
    throw new Problem('BAD_ANSWER', `Unexpected pairing address from ${name}: ${pairUrl}`)
  }

  const appLink = `t3code://pair?${new URLSearchParams({ pairingUrl: pairUrl })}`

  return { appLink, link: pairUrl, address, code: credential }
}

/** Links this computer to a station's T3. Gives the address that T3 asks to add. */
export async function linkHere(name: string): Promise<string> {
  // The link goes to T3 and is not printed.
  const { appLink, address } = await invite(name, 'mac')
  const program = process.platform === 'darwin' ? 'open' : 'xdg-open'
  const opened = await execa(program, [appLink], { reject: false })
  if (!opened.failed) return address

  throw new Problem('NO_T3', 'Cannot open T3 Code on this machine', [`link ${name} --show`])
}
