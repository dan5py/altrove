import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs'
import type { Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { git, GitError, line, paths } from './git.ts'
import { isLockedByOthers } from './index-lock.ts'

/** The full state of a worktree: commits, staged content and files on disk. */
export interface Snapshot {
  /** Commit that holds the state. The same state always gets the same id. */
  id: string
  branch: string
  head: string
  index: string
  files: string
}

/** `.env` files that no commit has would be lost with the worktree. */
export class LocalConfiguration extends Error {}

/** A merge, rebase or similar is halfway: there is no state worth moving yet. */
export class NotReady extends Error {}

const ENV_PATHS = [':(glob)**/.env', ':(glob)**/.env.*']
const TEMPLATE = /^\.env\.(example|sample|template)$/

const FIXED_IDENTITY = {
  GIT_AUTHOR_NAME: 'altrove',
  GIT_AUTHOR_EMAIL: 'altrove@localhost',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'altrove',
  GIT_COMMITTER_EMAIL: 'altrove@localhost',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
}

export function isPrivateEnv(path: string): boolean {
  const name = basename(path)
  return (name === '.env' || name.startsWith('.env.')) && !TEMPLATE.test(name)
}

/** A matching snapshot says nothing about local configuration excluded from the exchange. */
export function unsharedEnvFiles(repo: string): string[] {
  const candidates = paths(repo, [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude=node_modules/',
    '--',
    ...ENV_PATHS,
  ]).filter(isPrivateEnv)
  if (!candidates.length) return []

  const tracked = new Set(paths(repo, ['ls-tree', '-r', '-z', '--name-only', 'HEAD']))

  return candidates.filter((path) => !tracked.has(path))
}

export function checkRelease(folders: string[]): void {
  const files = folders.flatMap((folder) =>
    unsharedEnvFiles(folder).map((path) => JSON.stringify(join(folder, path)))
  )
  if (files.length) {
    throw new LocalConfiguration(
      `.env files that no commit has would be lost\nMove them out of the folder first:\n${files.join('\n')}`
    )
  }
}

/** Nothing also if a folder of the path is now a file, which `throwIfNoEntry` does not cover. */
function statOf(path: string): Stats | undefined {
  try {
    return lstatSync(path)
  } catch {
    return undefined
  }
}

/** Whether a path is still a file of its own, and not a folder or something behind a link to another folder. */
function isFileHere(repo: string, path: string): boolean {
  const file = statOf(join(repo, path))
  return (
    !!file &&
    !file.isDirectory() &&
    realpathSync(dirname(join(repo, path))) === join(realpathSync(repo), dirname(path))
  )
}

/** The same file under two names, on a disk that ignores case. */
export function sameFile(repo: string, one: string, other: string): boolean {
  if (one.toLowerCase() !== other.toLowerCase()) return false

  const found = statOf(join(repo, one))

  return !!found && found.ino === statOf(join(repo, other))?.ino
}

type Env = Record<string, string>

/** Runs `use` with an index of its own, so that the real one stays as it is. */
export function withTempIndex<T>(use: (env: Env) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'altrove-index-'))
  try {
    return use({ GIT_INDEX_FILE: join(dir, 'index') })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Leaves out what stays where it is, staged or not: the `.env` files that no commit has yet, and repositories inside
 * this one, of which Git would only carry the commit id.
 */
function withoutLocal(repo: string, head: string, tree: string): string {
  const added = paths(repo, [
    'diff-tree',
    '-r',
    '-z',
    '--no-renames',
    '--diff-filter=A',
    head,
    tree,
  ])

  const local: string[] = []
  for (let i = 0; i < added.length; i += 2) {
    if (added[i]!.includes(' 160000 ') || isPrivateEnv(added[i + 1]!)) local.push(added[i + 1]!)
  }

  if (!local.length) return tree

  return withTempIndex((env) => {
    git(repo, ['read-tree', tree], { env })

    updateIndex(repo, env, ['--force-remove'], local)

    return line(repo, ['write-tree'], { env })
  })
}

const MARKERS = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'rebase-merge',
  'rebase-apply',
  'index.lock',
]

interface Ready {
  head: string
  index: string
  /** The index of the last snapshot. */
  knownIndex: string
}

/** Where to read a repository, if no operation is halfway in it. */
function ready(repo: string): Ready {
  const files = [...MARKERS, 'index', 'altrove-index']

  // One call, because on a Mac starting Git costs more than what it does here.
  const found = line(repo, [
    'rev-parse',
    '--path-format=absolute',
    ...files.flatMap((file) => ['--git-path', file]),
    'HEAD^{commit}',
  ]).split('\n')

  // With a line break in the path of the repository, a marker would be looked for in the wrong place.
  if (found.length !== files.length + 1) throw new Error(`Cannot read the Git folder of ${repo}`)

  const marker = MARKERS.find((name, i) => {
    const file = found[i]!
    return existsSync(file) && (name !== 'index.lock' || isLockedByOthers(file))
  })
  if (marker) throw new NotReady(`${repo}: Git operation in progress (${marker})`)

  return { head: found.at(-1)!, knownIndex: found.at(-2)!, index: found.at(-3)! }
}

interface SnapshotOptions {
  /**
   * Trusts that a file is unchanged if its size, times and inode are, as `git status` does. Without it, every file is
   * read again: slower, but it also finds what leaves no trace there, such as a change of the filters of Git.
   */
  quick?: boolean
}

/**
 * Records the state without touching the worktree, the index or the branch.
 *
 * `last` is the last snapshot both sides agreed on. A file it contains stays part of the state even if
 * this machine ignores it: the two sides can have different global ignore rules, and a file missing from
 * a snapshot reads as deleted.
 */
export function takeSnapshot(
  repo: string,
  last?: Snapshot,
  { quick = false }: SnapshotOptions = {}
): Snapshot {
  const { head, index: realIndex, knownIndex } = ready(repo)

  // Without `--short`, which adds `heads/` if a tag has the same name.
  const symbolic = line(repo, ['symbolic-ref', '--quiet', 'HEAD'], { ok: [0, 1] })
  const branch = symbolic.replace(/^refs\/heads\//, '')

  const index = stagedTree(repo, head, realIndex)

  const files = withTempIndex((env) => {
    if (!quick || !readKnown(repo, env, index, knownIndex)) {
      git(repo, ['read-tree', index], { env })
    }

    const staged = paths(repo, ['ls-files', '-s', '-z'], { env })
    const local = staysHere(repo, env, staged)
    if (last) keepAgreed(repo, env, last, staged)

    const excluded = local.map((path) => `:(top,literal,exclude)${path.replace(/\/$/, '')}`)
    git(repo, ['add', '--all', '--', ':/', ...excluded], { env })

    const tree = line(repo, ['write-tree'], { env })

    remember(env, knownIndex)

    return tree === index ? tree : withoutLocal(repo, head, tree)
  })

  const isLast =
    last?.branch === branch && last.head === head && last.index === index && last.files === files

  return isLast ? last : record(repo, { branch, head, index, files })
}

/**
 * Starts from the index of the last snapshot, so that Git reads again only the files that have changed since. `--reset`
 * makes it hold exactly `tree`, and takes from the old one only what it knows of the files on disk.
 */
function readKnown(repo: string, env: Env, tree: string, knownIndex: string): boolean {
  try {
    const { mtimeMs } = statSync(knownIndex)

    copyFileSync(knownIndex, env.GIT_INDEX_FILE!)
    git(repo, ['read-tree', '--reset', tree], { env })
    datePast(env.GIT_INDEX_FILE!, mtimeMs)

    return true
  } catch {
    // The first snapshot of this repository, or a file that this Git cannot read.
    return false
  }
}

/** The snapshot is good without it, so a full disk must not stop the exchange here. */
function remember(env: Env, knownIndex: string): void {
  const copy = `${knownIndex}.${process.pid}`
  try {
    copyFileSync(env.GIT_INDEX_FILE!, copy)
    datePast(copy, statSync(env.GIT_INDEX_FILE!).mtimeMs)
    renameSync(copy, knownIndex)
  } catch {
    rmSync(copy, { force: true })
  }
}

/**
 * Git reads again a file that is not older than the index, because it can have changed right after it was read. An index
 * that is written again without reading the files would hide such a change for ever, so it keeps the time of the one that
 * it comes from, rounded down because Git compares seconds.
 */
export function datePast(index: string, mtimeMs: number): void {
  const seconds = Math.floor(mtimeMs / 1000)
  utimesSync(index, seconds, seconds)
}

function stagedTree(repo: string, head: string, realIndex: string): string {
  try {
    // From a copy, because `write-tree` locks the index that it reads, and he can be using Git at the same moment.
    const tree = withTempIndex((env) => {
      if (existsSync(realIndex)) copyFileSync(realIndex, env.GIT_INDEX_FILE!)
      return line(repo, ['write-tree'], { env })
    })

    return withoutLocal(repo, head, tree)
  } catch (error) {
    if (error instanceof GitError) throw new NotReady(error.message)
    throw error
  }
}

/** What `git add` must not take. */
function staysHere(repo: string, env: Env, staged: string[]): string[] {
  // Before `git add`, so that no secret gets into the object store. A path that ends with a slash is a repository of
  // its own: `git add` fails on one without commits.
  const untracked = paths(repo, ['ls-files', '-z', '--others', '--exclude-standard'], { env })
  const local = untracked.filter((path) => isPrivateEnv(path) || path.endsWith('/'))

  // A submodule travels when its new commit is staged. The files in it do not, so the two sides would never agree.
  const submodules = staged.filter((entry) => entry.startsWith('160000 ')).map(pathOf)

  return [...local, ...submodules]
}

/** The path in a line of `ls-files -s` or `ls-tree`. */
export const pathOf = (entry: string) => entry.slice(entry.indexOf('\t') + 1)

/** Adds the files of the last agreed state that are still here and that `git add` would ignore. */
function keepAgreed(repo: string, env: Env, last: Snapshot, entries: string[]): void {
  const staged = new Set(entries.map(pathOf))
  const names = new Map([...staged].map((path) => [path.toLowerCase(), path]))
  const agreed = new Set(paths(repo, ['ls-tree', '-r', '-z', '--name-only', last.files]))
  const oldNames: string[] = []

  const kept = [...agreed].filter((path) => {
    if (staged.has(path) || isPrivateEnv(path) || !isFileHere(repo, path)) return false

    const twin = names.get(path.toLowerCase())
    if (!twin || !sameFile(repo, path, twin)) return true

    // One file, and a rename that only changes case. Done here, the index has the new name. Done on the other side
    // and not staged there, the index still has the old one.
    if (agreed.has(twin) || !line(repo, ['ls-tree', last.index, `:(top,literal)${twin}`])) {
      return false
    }

    oldNames.push(twin)

    return true
  })

  if (oldNames.length) updateIndex(repo, env, ['--force-remove'], oldNames)
  if (kept.length) updateIndex(repo, env, ['--add', '--replace'], kept)
}

function updateIndex(repo: string, env: Env, options: string[], files: string[]): void {
  git(repo, ['update-index', ...options, '-z', '--stdin'], { env, input: `${files.join('\0')}\0` })
}

export function record(repo: string, state: Omit<Snapshot, 'id'>): Snapshot {
  const staged = line(repo, ['commit-tree', state.index, '-p', state.head, '-m', 'index'], {
    env: FIXED_IDENTITY,
  })

  const id = line(
    repo,
    ['commit-tree', state.files, '-p', state.head, '-p', staged, '-m', state.branch || '-'],
    {
      env: FIXED_IDENTITY,
    }
  )

  return { id, ...state }
}

/** Fingerprint of all branches, to tell whether the Mac's copy of them, kept under another prefix, is complete. */
export function branchesOf(repo: string, under = 'refs/heads'): string {
  const branches = line(repo, [
    'for-each-ref',
    `--format=%(refname:lstrip=${under.split('/').length}) %(objectname)`,
    under,
  ])
  return createHash('sha256').update(branches).digest('hex')
}

/** Git takes any name for a ref, and the commands that get it later would read some as an option or as another ref. */
export function isBranchName(name: string): boolean {
  const wrong =
    /^-|^HEAD$|[^!-~\u00a0-\uffff]|[~^:?*[\\]|\.\.|@\{|^@$|(^|\/)\.|\/\/|^\/|\/$|\.$|\.lock(\/|$)/

  return name !== '' && !wrong.test(name)
}

export function readSnapshot(repo: string, id: string): Snapshot {
  const [commit, head, index, files] = line(repo, [
    'rev-parse',
    id,
    `${id}^1`,
    `${id}^2^{tree}`,
    `${id}^{tree}`,
  ]).split('\n') as [string, string, string, string]

  const branch = line(repo, ['show', '--no-patch', '--format=%s', id])
  if (branch !== '-' && !isBranchName(branch)) {
    throw new Error(`Not a branch name: ${JSON.stringify(branch)}`)
  }

  return { id: commit, branch: branch === '-' ? '' : branch, head, index, files }
}
