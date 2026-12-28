import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

import { readJson, writeJson } from './json-file.ts'
import { Problem } from './problem.ts'

const Node = z.object({
  /** The alias that gives it orders. */
  ssh: z.string(),
  /** How the user reaches it as root or with sudo, and what the stations are reached at: `node add` got them. */
  host: z.string().optional(),
  address: z.string().optional(),
})

const Config = z.looseObject({
  /** The machines that host stations. */
  nodes: z.record(z.string(), Node).default({}),
  /** Whether the background sync asks npm for a newer Altrove. */
  updateCheck: z.boolean().default(true),
})

export type Node = z.output<typeof Node>

const LastGroups = z.record(z.string(), z.string())

/** Rules of the user for the agents of every station. */
export const RULES = join(homedir(), '.config/altrove/rules.md')

const CONFIG = process.env.ALTROVE_CONFIG ?? join(homedir(), '.config/altrove/config.json')
const GROUPS = join(homedir(), '.local/state/altrove/projects.json')

const readConfig = () => readJson(CONFIG, Config, { nodes: {}, updateCheck: true })

export const knownNodes = (): Record<string, Node> => readConfig().nodes

export const looksForNewVersions = (): boolean => readConfig().updateCheck

/** The same for what cannot go on without one. */
export function nodes(): Record<string, Node> {
  const found = knownNodes()
  if (!Object.keys(found).length) {
    throw new Problem('NO_NODE', 'No nodes configured', ['node add <name> <host>'])
  }

  return found
}

export const knownNode = (name: string): Node | undefined => knownNodes()[name]

export function rememberNode(name: string, node: Node): void {
  // As the user wrote it, without the defaults.
  const config = readJson(CONFIG, z.looseObject({ nodes: z.looseObject({}).default({}) }), {
    nodes: {},
  })
  writeJson(CONFIG, { ...config, nodes: { ...config.nodes, [name]: node } })
}

export function forgetNode(name: string): void {
  const config = readJson(CONFIG, z.looseObject({ nodes: z.looseObject({}).default({}) }), {
    nodes: {},
  })

  const { [name]: _, ...others } = config.nodes
  writeJson(CONFIG, { ...config, nodes: others })
}

/** The group of stations that a project used last, so it has to be given only once. */
export function groupOfProject(folder: string): string | undefined {
  return readJson(GROUPS, LastGroups, {})[folder]
}

export const foldersWithGroup = (): string[] => Object.keys(readJson(GROUPS, LastGroups, {}))

export function rememberGroup(folder: string, group: string): void {
  const all = readJson(GROUPS, LastGroups, {})
  if (all[folder] !== group) writeJson(GROUPS, { ...all, [folder]: group })
}
