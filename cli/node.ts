import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'

import { Problem } from './problem.ts'
import { ProgramFailed, run } from './run.ts'
import type { RunOptions } from './run.ts'

/** As the node writes them: `4` and `6GiB`. Null is no limit. A node that was not updated leaves some of them out. */
export const Limits = z.object({
  cpus: z.string().nullish(),
  memory: z.string().nullish(),
  disk: z.string().nullish(),
})

const StationInfo = Limits.extend({
  name: z.string(),
  running: z.boolean(),
  image: z.string().nullable(),
  address: z.string(),
  t3Port: z.number(),
  sshPort: z.number().nullable(),
  /** `clean` is ready for a job. `cleaning` is being emptied. */
  state: z.enum(['clean', 'cleaning', 'used', 'failed']),
  /** Used by hand, with `altrove hold`. A node that was not updated leaves it out. */
  held: z.boolean().default(false),
  /** In UTC. Counts only while `held` is true. Missing if the hold is older than this field. */
  heldSince: z.string().nullish(),
  /** Measured, see `gate`. A node that was not updated leaves it out. */
  outOfMemory: z.boolean().default(false),
})

const ImageState = z.enum(['built', 'building', 'failed'])

/** What a project image is made from, which the node keeps to rebuild it. */
const Recipe = z.object({
  image: z.string(),
  id: z.string(),
  state: ImageState,
})

/** A node that was not updated leaves out what has a default. */
const NodeStatus = z.object({
  stations: z.array(StationInfo),
  images: z.array(z.string()),
  recipes: z.array(Recipe).default([]),
  /** Of the last build of `station-base`. The image of before stays in use after one that failed. */
  baseImage: ImageState.default('built'),
  revision: z.string().default(''),
  /** The release of Altrove that its scripts are from. */
  version: z.string().default(''),
  /** An update, usually of the kernel, waits for a restart of the machine. */
  needsRestart: z.boolean().default(false),
  /** Whether the rules of the network of the stations are loaded. */
  isolated: z.boolean().default(true),
  /** Per cent of the space for the stations. */
  diskUsed: z.number().default(0),
})

const NewStation = StationInfo.extend({ hostKey: z.string() })
const Refusal = z.object({ error: z.string() })

export type StationInfo = z.output<typeof StationInfo>
export type Limits = z.output<typeof Limits>
export type NodeStatus = z.output<typeof NodeStatus>

const SSH = join(homedir(), '.ssh')
const KNOWN_HOSTS = join(SSH, 'known_hosts_altrove')
const ALIASES = join(SSH, 'config.d/16-altrove.conf')

/** The node answered no, so nothing happened. After any other error the order can have been carried out. */
export class OrderRefused extends Problem {}

/** Sends one order to a node and gives its answer. `host` is an alias for the user that can only run the gate. */
async function ask(host: string, words: string[], options?: RunOptions): Promise<unknown> {
  // The gate reports its own errors as JSON, with an exit code that makes ssh fail too.
  const text = await run('ssh', [host, words.join(' ')], options).catch((error: unknown) => {
    if (error instanceof ProgramFailed && error.stdout) return error.stdout
    throw new Problem('NODE_SILENT', `${host} unreachable: ${(error as Error).message}`)
  })

  let answer: unknown
  try {
    answer = JSON.parse(text)
  } catch {
    throw badAnswer(host, text)
  }

  const refusal = Refusal.safeParse(answer)
  if (refusal.success) throw new OrderRefused('ORDER_REFUSED', refusal.data.error)

  return answer
}

function badAnswer(host: string, text: string): Problem {
  return new Problem('BAD_ANSWER', `Invalid answer from ${host}: ${text.slice(0, 300)}`)
}

async function askFor<Schema extends z.ZodType>(
  schema: Schema,
  host: string,
  words: string[]
): Promise<z.output<Schema>> {
  const answer = await ask(host, words)
  const checked = schema.safeParse(answer)
  if (!checked.success) throw badAnswer(host, z.prettifyError(checked.error))

  return checked.data
}

export const statusOf = (host: string) => askFor(NodeStatus, host, ['status'])

/** What a new station starts with. Memory and disk are in GiB. The node has a default for what is missing. */
export interface Wanted {
  memory?: number | undefined
  disk?: number | undefined
  cpus?: number | undefined
}

export function createOn(host: string, name: string, { memory, disk, cpus }: Wanted) {
  // The first is the image: the first job of the station chooses it.
  const words = [undefined, memory, disk, cpus].map((value) => String(value ?? '-'))
  const last = words.findLastIndex((word) => word !== '-')

  return askFor(NewStation, host, ['create', name, ...words.slice(0, last + 1)])
}

/** Changes the limits of a station that exists. What is missing stays as it is. */
export function resizeOn(host: string, name: string, { memory, disk, cpus }: Wanted) {
  const words = [memory, disk, cpus].map((value) => String(value ?? '-'))
  return askFor(NewStation, host, ['resize', name, ...words])
}

/** `rest` of a reset is the image, or `-` for the current one, then what the gate asks for. */
export async function order(
  host: string,
  verb: 'start' | 'stop' | 'reset' | 'hold' | 'remove',
  name: string,
  ...rest: string[]
): Promise<void> {
  await ask(host, [verb, name, ...rest])
}

/**
 * Gives the node what a project image is made from: an archive as `keep-recipe` describes it. With `wait` this ends when
 * the image is there.
 */
export async function makeImage(
  host: string,
  { name, id, archive }: { name: string; id: string; archive: Uint8Array },
  wait: boolean
): Promise<void> {
  await ask(host, ['image', name, id, ...(wait ? ['wait'] : [])], { input: archive, timeout: 0 })
}

/** In its place if it is there already: the file can be in a repository of the user. */
function replaceBlock(file: string, starts: (line: string) => boolean, lines: string[]): void {
  const all = existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n') : []
  const found = all.findIndex(starts)
  const from = found < 0 ? all.length : found

  let to = Math.min(from + 1, all.length)
  while (to < all.length && /^\s+\S/.test(all[to]!)) to++
  all.splice(from, to - from, ...lines)

  const text = all.join('\n').trimEnd()

  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${text.trimStart()}\n`, { mode: 0o600 })
}

export const NODE_KEY = 'id_ed25519_altrove_nodes'
export const STATION_KEY = 'id_ed25519_altrove'

function addAlias(name: string, key: string, settings: string[]): void {
  replaceBlock(ALIASES, (line) => line === `Host ${name}`, [
    `Host ${name}`,
    ...settings.map((setting) => `  ${setting}`),
    `  IdentityFile ~/.ssh/${key}`,
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    // Whatever the user asks for all computers: whoever is root on a station could use his keys.
    '  ForwardAgent no',
    '  ForwardX11 no',
    '  PermitLocalCommand no',
    '  BatchMode yes',
    '  StrictHostKeyChecking yes',
    '  ConnectTimeout 10',
    '  ServerAliveInterval 5',
    '  ServerAliveCountMax 3',
    '  ControlMaster auto',
    '  ControlPath ~/.ssh/control-%C',
    '  ControlPersist 5m',
  ])

  // Many configurations read this folder already. The line must come first, or it would belong to the last Host.
  const main = join(SSH, 'config')
  const text = existsSync(main) ? readFileSync(main, 'utf8') : ''
  if (
    !/^\s*Include\s.*config\.d\/(\*|16-altrove)/m.test(text.split(/^\s*(?:Host|Match)\s/im)[0]!)
  ) {
    writeFileSync(main, `Include ~/.ssh/config.d/16-altrove.conf\n\n${text}`, { mode: 0o600 })
  }
}

/** Makes `ssh <name>` work, and pins the station's identity as the node reported it. */
export function addSshAlias(
  { name, address, sshPort }: StationInfo,
  hostKey: string,
  node: string
): void {
  replaceBlock(KNOWN_HOSTS, (line) => line.startsWith(`station-${name} `), [
    `station-${name} ${hostKey}`,
  ])

  addAlias(name, STATION_KEY, [
    `# On node ${node}`,
    `HostName ${address}`,
    `Port ${sshPort}`,
    'User ubuntu',
    `HostKeyAlias station-${name}`,
    'UserKnownHostsFile ~/.ssh/known_hosts_altrove',
  ])
}

export function removeSshAlias(name: string): void {
  replaceBlock(ALIASES, (line) => line === `Host ${name}`, [])
  replaceBlock(KNOWN_HOSTS, (line) => line.startsWith(`station-${name} `), [])
}

const nameOf = (block: string) => /^Host (\S+)/.exec(block)?.[1] ?? ''
const addressOf = (block: string) => /^\s+HostName (\S+)/m.exec(block)?.[1]
const nodeOf = (block: string) => /^\s+# On node (\S+)$/m.exec(block)?.[1]

const isStation = (block: string) => /^\s+User ubuntu$/m.test(block)

function aliasBlocks(): string[] {
  return existsSync(ALIASES) ? readFileSync(ALIASES, 'utf8').split(/^(?=Host )/m) : []
}

export const hasAlias = (name: string) => aliasBlocks().some((block) => nameOf(block) === name)

/** Whether `ssh <name>` leads to this station. Another computer can have made it again, or moved the node. */
export function isAliasOf({ name, address, sshPort }: StationInfo, node: string): boolean {
  const block = aliasBlocks().find((candidate) => nameOf(candidate) === name)
  const port = block && /^\s+Port (\d+)$/m.exec(block)?.[1]

  return (
    !!block && nodeOf(block) === node && addressOf(block) === address && Number(port) === sshPort
  )
}

/**
 * The stations of a node that this computer has an alias for, also when the node does not answer. An alias made before
 * they had the name of the node in them is `unsure`: another node can be behind the same address.
 */
export function aliasesOn(ssh: string, address?: string): { sure: string[]; unsure: string[] } {
  const blocks = aliasBlocks()
  const gate = blocks.find((block) => nameOf(block) === ssh)
  const addresses = [address, gate && addressOf(gate)]
  const stations = blocks.filter(isStation)

  return {
    sure: stations.filter((block) => nodeOf(block) === ssh).map(nameOf),
    unsure: stations
      .filter((block) => !nodeOf(block) && addresses.includes(addressOf(block)))
      .map(nameOf),
  }
}

interface NodeLogin {
  address: string
  port: string
  hostKeyAlias: string | undefined
  knownHosts: string | undefined
}

/** The alias that gives orders to a node. It trusts the host key that the user's own connection already trusts. */
export function addNodeAlias(alias: string, login: NodeLogin): void {
  const { address, port, hostKeyAlias, knownHosts } = login

  addAlias(alias, NODE_KEY, [
    `HostName ${address}`,
    `Port ${port}`,
    'User altrove-gate',
    ...(hostKeyAlias ? [`HostKeyAlias ${hostKeyAlias}`] : []),
    ...(knownHosts ? [`UserKnownHostsFile ${knownHosts}`] : []),
  ])
}
