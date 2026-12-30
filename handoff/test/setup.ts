import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'

import { localStation } from '../src/station.ts'
import { adopt, sync as syncJob } from '../src/sync.ts'
import type { Job, Repo, RepoResult } from '../src/sync.ts'

// Keeps the personal Git configuration, and the signing key in it, out of the tests.
process.env.GIT_CONFIG_GLOBAL = '/dev/null'
process.env.GIT_CONFIG_SYSTEM = '/dev/null'
process.env.XDG_CONFIG_HOME = '/dev/null'
process.env.ALTROVE_STATE = realpathSync(mkdtempSync(join(tmpdir(), 'altrove-state-')))
process.on('exit', () => rmSync(process.env.ALTROVE_STATE!, { recursive: true, force: true }))

let template: string | undefined

export function run(repo: string, ...args: string[]) {
  // The cleaning that Git starts in the background can make the next command fail: see git.ts.
  return execFileSync('git', ['-c', 'maintenance.auto=false', '-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd()
}

export function write(repo: string, path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), text)
}

export const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8')

export function numbered(count: number) {
  return Array.from({ length: count }, (_, i) => `line ${i}\n`).join('')
}

export type Pair = Job & { repos: [Repo] }

export const sync = (pair: Pair): RepoResult => syncJob(pair)[pair.repos[0].name]!

/** What `altrove resolve` does. */
export function settle(pair: Pair, theirs: string): RepoResult {
  return syncJob(pair, undefined, new Map([[pair.repos[0].name, theirs]]))[pair.repos[0].name]!
}

export interface World {
  mac: string
  pair: Pair
  station: string
  /** Asked before every step on the station. */
  busy: () => boolean
  origin: string
  macRepo: string
}

const PATH_FILES = [
  'mac/.git',
  'mac-repo/.git/worktrees/mac/gitdir',
  'mac-repo/.git/config',
  'station/.git/config',
  'origin.git/config',
]

/** Builds the empty world once per worker so each test copies files instead of running Git 15 times. */
function templateWorld(): string {
  if (template) return template

  const root = realpathSync(mkdtempSync(join(tmpdir(), 'altrove-template-')))
  process.on('exit', () => rmSync(root, { recursive: true, force: true }))

  const seed = join(root, 'seed')
  run(root, 'init', '-q', '-b', 'main', seed)

  const identity = (repo: string, name: string) => {
    run(repo, 'config', 'user.name', name)
    run(repo, 'config', 'user.email', `${name}@example.com`)
  }
  identity(seed, 'seed')
  write(seed, 'a.txt', numbered(40))
  write(seed, 'b.txt', numbered(40))
  write(seed, '.gitignore', 'node_modules/\n.env\n')
  run(seed, 'add', '-A')
  run(seed, 'commit', '-qm', 'first')

  const origin = join(root, 'origin.git')
  run(root, 'clone', '-q', '--bare', seed, origin)

  const macRepo = join(root, 'mac-repo')
  const station = join(root, 'station')
  run(root, 'clone', '-q', origin, macRepo)
  run(root, 'clone', '-q', origin, station)
  identity(macRepo, 'mac')
  identity(station, 'agent')
  run(station, 'switch', '-qc', 'work')

  const mac = join(root, 'mac')
  adopt({ name: 'one', mac, folder: station }, macRepo, 'work', run(station, 'rev-parse', 'HEAD'))
  rmSync(seed, { recursive: true, force: true })

  template = root

  return root
}

export function world(t: TestContext): World {
  const base = templateWorld()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'altrove-test-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  cpSync(base, root, { recursive: true })

  for (const file of PATH_FILES) {
    const path = join(root, file)
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll(base, root))
  }

  const mac = join(root, 'mac')
  const station = join(root, 'station')

  // Copying changes file inodes; refreshing keeps plumbing such as `sparse-checkout` from seeing stale entries.
  run(mac, 'update-index', '-q', '--refresh')
  run(station, 'update-index', '-q', '--refresh')

  const here: World = {
    mac,
    station,
    macRepo: join(root, 'mac-repo'),
    origin: join(root, 'origin.git'),
    busy: () => false,
    pair: undefined as never,
  }

  const whyBusy = () => (here.busy() ? 'the agent is working' : undefined)
  here.pair = {
    station: localStation(station, whyBusy),
    repos: [{ name: 'one', mac: here.mac, folder: station }],
  }

  return here
}
