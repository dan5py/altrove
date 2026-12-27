import { copyFileSync, lstatSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { commitOf, git, GitError, line, paths } from './git.ts'
import { indexOf, withLockedIndex } from './index-lock.ts'
import {
  datePast,
  isPrivateEnv,
  pathOf,
  sameFile,
  takeSnapshot,
  withTempIndex,
} from './snapshot.ts'
import type { Snapshot } from './snapshot.ts'

export type ApplyResult =
  | { done: true }
  | { done: false; reason: 'changed-meanwhile' | 'would-overwrite' | 'branch'; paths: string[] }

/** The station can choose the server that Git LFS asks for a file. `git lfs pull` gets what is missing. */
export const WITHOUT_DOWNLOADS = { GIT_LFS_SKIP_SMUDGE: '1' }

const CHANGED: ApplyResult = { done: false, reason: 'changed-meanwhile', paths: [] }

/**
 * Brings the worktree from `current` to `target`. If the worktree is no longer at `current`, or a file Git
 * does not track is in the way, it changes nothing and says why.
 */
export function applySnapshot(
  repo: string,
  current: Snapshot,
  target: Snapshot,
  last?: Snapshot
): ApplyResult {
  if (target.branch !== current.branch && !canTakeBranch(repo, target)) {
    return { done: false, reason: 'branch', paths: [target.branch || 'detached HEAD'] }
  }

  // From before the check to the end, so that nothing can be staged or committed in between.
  const result = withLockedIndex(repo, (index) => {
    if (takeSnapshot(repo, last, { quick: true }).id !== current.id) return CHANGED

    const local = localEntries(repo, current)

    const blocked = [
      ...filesInTheWay(repo, current, target),
      ...stagedInTheWay(repo, local, target),
    ]
    if (blocked.length) {
      return { done: false, reason: 'would-overwrite', paths: blocked } satisfies ApplyResult
    }

    // Everything that can fail comes before the first file moves.
    prepareIndex(repo, index.next, current, target)
    keepLocalEntries(repo, index.next, local, target)

    if (!moveFiles(repo, current, target, last)) return CHANGED

    moveBranch(repo, current, target)

    // It only spares work to the next `git status`. An error, as from a filter that is not installed, must not leave the
    // old index next to the new files.
    try {
      const env = { GIT_INDEX_FILE: index.next }
      git(repo, ['update-index', '-q', '--refresh'], { env, ok: [0, 1, 128] })
    } finally {
      index.replace()
    }

    return { done: true } satisfies ApplyResult
  })

  return result ?? CHANGED
}

/** Says whether it did. If not, the files have changed and none was written. */
function moveFiles(repo: string, current: Snapshot, target: Snapshot, last?: Snapshot): boolean {
  return withTempIndex((env) => {
    git(repo, ['read-tree', current.files], { env })

    try {
      readAgain(repo, env, current, target)

      // Refuses, before writing anything, if a file it has to change is not as in `current`.
      git(repo, ['read-tree', '-m', '-u', current.files, target.files], {
        env: { ...env, ...WITHOUT_DOWNLOADS },
      })

      return true
    } catch (error) {
      // Without an edit to explain it, such as with a full disk, trying again would give the same error for ever.
      if (error instanceof GitError && takeSnapshot(repo, last).id !== current.id) return false
      throw error
    }
  })
}

function moveBranch(repo: string, current: Snapshot, target: Snapshot): void {
  if (target.branch !== current.branch) {
    git(repo, ['update-ref', '-m', 'altrove: handoff', `refs/heads/${target.branch}`, target.head])
    git(repo, ['symbolic-ref', '-m', 'altrove: handoff', 'HEAD', `refs/heads/${target.branch}`])
  } else if (target.head !== current.head) {
    git(repo, ['update-ref', '-m', 'altrove: handoff', 'HEAD', target.head, current.head])
  }
}

function isSparse(repo: string): boolean {
  return line(repo, ['config', '--type=bool', 'core.sparseCheckout'], { ok: [0, 1] }) === 'true'
}

/** Writes in `next` the index that `target` asks for. */
function prepareIndex(repo: string, next: string, current: Snapshot, target: Snapshot): void {
  const entries = paths(repo, ['ls-files', '-v', '-z'])

  // A letter other than H is a file that Git was told not to look at: he would not see what has just arrived in it, and
  // `--reset` can refuse to replace it. An entry that is not in the tree is a mark of `git add -N`, and it would stay on
  // an empty file.
  const isPlain =
    entries.every((entry) => entry.startsWith('H ')) &&
    entries.length === paths(repo, ['ls-tree', '-r', '-z', '--name-only', current.index]).length

  // They decide what Git makes of a file, so what the index knows of the files that stay can be wrong now.
  const attributes = ['--', ':(top,glob)**/.gitattributes']

  const hasNewRules = (['files', 'index'] as const).some((part) =>
    line(repo, ['diff-tree', '-r', current[part], target[part], ...attributes])
  )

  // With `--reset` the index keeps what it knows of the files that stay, so that the refresh reads only the others.
  const env = { GIT_INDEX_FILE: next }
  if (entries.length && isPlain && !hasNewRules) {
    const index = indexOf(repo)
    copyFileSync(index, next)
    git(repo, ['read-tree', '--reset', target.index], { env })
    datePast(next, statSync(index).mtimeMs)
  } else {
    git(repo, ['read-tree', target.index], { env })
  }
}

/** What is staged and a snapshot leaves out. The index can be the only place that has it. */
function localEntries(repo: string, current: Snapshot): string[] {
  const known = entriesOf(repo, current.index)

  return paths(repo, ['ls-files', '-s', '-z']).filter((entry) => {
    const path = pathOf(entry)
    return !known.has(path) && (isPrivateEnv(path) || entry.startsWith('160000 '))
  })
}

/** The ones that the target would replace with other content. */
function stagedInTheWay(repo: string, local: string[], target: Snapshot): string[] {
  if (!local.length) return []

  const arriving = entriesOf(repo, target.index)

  return local.map(pathOf).filter((path, i) => {
    const there = arriving.get(path)
    return there && idIn(there) !== idIn(local[i]!)
  })
}

const idIn = (entry: string) => /[0-9a-f]{40,}/.exec(entry)?.[0]

function keepLocalEntries(repo: string, next: string, local: string[], target: Snapshot): void {
  const arriving = local.length ? entriesOf(repo, target.index) : new Map<string, string>()
  const kept = local.filter((entry) => !arriving.has(pathOf(entry)))
  if (!kept.length) return

  git(repo, ['update-index', '-z', '--index-info'], {
    env: { GIT_INDEX_FILE: next },
    input: `${kept.join('\0')}\0`,
  })
}

/**
 * Puts the real content of the files about to change in the index. The check before this one trusts their size and
 * times, and that is not enough to overwrite them.
 */
function readAgain(
  repo: string,
  env: Record<string, string>,
  current: Snapshot,
  target: Snapshot
): void {
  // Files left out of a sparse checkout are not on disk, and would look like files that somebody has just deleted.
  if (isSparse(repo)) {
    git(repo, ['update-index', '-q', '--refresh'], { env, ok: [0, 1] })
    return
  }

  const changed = paths(repo, [
    'diff-tree',
    '-r',
    '-z',
    '--no-renames',
    '--diff-filter=a',
    current.files,
    target.files,
  ])

  // Git compares a submodule by itself, and here it would take the commit that is checked out in it.
  const files = changed.filter((_, i) => i % 2 && !changed[i - 1]!.startsWith(':160000 '))
  if (!files.length) return

  git(repo, ['update-index', '--remove', '-z', '--stdin'], { env, input: `${files.join('\0')}\0` })
}

/** Git overwrites the files it ignores without a word, also when it needs a folder where one of them is. */
function filesInTheWay(repo: string, current: Snapshot, target: Snapshot): string[] {
  const added = paths(repo, [
    'diff-tree',
    '-r',
    '-z',
    '--name-only',
    '--no-renames',
    '--diff-filter=A',
    current.files,
    target.files,
  ])

  const blocked = new Set<string>()
  let leaving: string[] | undefined
  for (const path of added) {
    // From the top, because a link on the way would show the files of another folder.
    const steps = path.split('/').map((_, i, all) => all.slice(0, i + 1).join('/'))

    const nearest =
      steps.find(
        (step) => !lstatSync(join(repo, step), { throwIfNoEntry: false })?.isDirectory()
      ) ?? path

    const found = lstatSync(join(repo, nearest), { throwIfNoEntry: false })
    if (!found) continue

    leaving ??= paths(repo, [
      'diff-tree',
      '-r',
      '-z',
      '--name-only',
      '--no-renames',
      '--diff-filter=D',
      current.files,
      target.files,
    ])

    const there = found.isDirectory()
      ? readdirSync(join(repo, nearest), { recursive: true, withFileTypes: true })
          .filter((entry) => !entry.isDirectory())
          .map((entry) => relative(repo, join(entry.parentPath, entry.name)))
      : [nearest]

    // On a disk that ignores case, a file that only changes case is its own obstacle.
    if (!there.every((file) => leaving!.some((old) => old === file || sameFile(repo, old, file)))) {
      blocked.add(nearest)
    }
  }

  return [...blocked]
}

/** Whether the worktree can move to the target's branch without losing commits or taking it from another worktree. */
function canTakeBranch(repo: string, target: Snapshot): boolean {
  if (!target.branch) return false

  const ref = `refs/heads/${target.branch}`
  if (git(repo, ['worktree', 'list', '--porcelain']).out.split('\n').includes(`branch ${ref}`)) {
    return false
  }

  // Git cannot have a branch `feat` next to `feat/search`.
  const parents = target.branch
    .split('/')
    .slice(0, -1)
    .map((_, i, all) => all.slice(0, i + 1).join('/'))
  if (
    line(repo, ['for-each-ref', '--count=1', `${ref}/`]) ||
    parents.some((parent) => commitOf(repo, `refs/heads/${parent}`))
  ) {
    return false
  }

  const here = commitOf(repo, ref)

  return (
    !here ||
    git(repo, ['merge-base', '--is-ancestor', here, target.head], { ok: [0, 1] }).code === 0
  )
}

export type MergeResult =
  | { merged: Omit<Snapshot, 'id'> }
  | { conflict: 'history' | 'files'; paths: string[] }

/** The same thing in the last agreed state and on the two sides. */
interface Versions<T> {
  last: T
  ours: T
  theirs: T
}

/** With `settle`, lines changed on both sides and commits made on both sides are taken from `ours`. */
export function mergeSnapshots(
  repo: string,
  versions: Versions<Snapshot>,
  settle: boolean
): MergeResult {
  const { ours } = versions
  const branch = pick(each(versions, 'branch')) ?? (settle ? ours.branch : undefined)
  const head = pick(each(versions, 'head')) ?? (settle ? ours.head : undefined)
  if (branch === undefined || !head) return { conflict: 'history', paths: [] }

  const files = mergeTrees(repo, each(versions, 'files'), settle)
  if ('paths' in files) return { conflict: 'files', paths: files.paths }

  const index = mergeTrees(repo, each(versions, 'index'), settle)
  if ('paths' in index) return { conflict: 'files', paths: index.paths }

  return { merged: { branch, head, index: index.tree, files: files.tree } }
}

function each({ last, ours, theirs }: Versions<Snapshot>, part: keyof Snapshot): Versions<string> {
  return { last: last[part], ours: ours[part], theirs: theirs[part] }
}

function pick({ last, ours, theirs }: Versions<string>): string | undefined {
  if (ours === theirs || theirs === last) return ours
  if (ours === last) return theirs

  return undefined
}

function mergeTrees(
  repo: string,
  trees: Versions<string>,
  settle: boolean
): { tree: string } | { paths: string[] } {
  const same = pick(trees)
  if (same) return { tree: same }

  const run = git(
    repo,
    // Otherwise a file added to a folder that the other side renamed is a conflict that nobody can settle.
    [
      '-c',
      'merge.directoryRenames=false',
      'merge-tree',
      '--write-tree',
      ...(settle ? ['-X', 'ours'] : []),
      '-z',
      '--name-only',
      '--no-messages',
      `--merge-base=${trees.last}`,
      trees.ours,
      trees.theirs,
    ],
    { ok: [0, 1] }
  )

  const [tree = '', ...names] = run.out.split('\0').filter(Boolean)
  if (run.code === 0) return { tree: tree.trim() }

  return (settle && takeOurs(repo, tree.trim(), names, trees)) || { paths: names }
}

/** The files of a tree by path, as `git update-index --index-info` reads them. */
function entriesOf(repo: string, tree: string): Map<string, string> {
  const entries = paths(repo, ['ls-tree', '-r', '-z', tree])
  return new Map(entries.map((entry) => [pathOf(entry), entry]))
}

/** Ends what `-X ours` leaves open, such as a file changed here and deleted there. */
function takeOurs(
  repo: string,
  tree: string,
  names: string[],
  { last, ours, theirs }: Versions<string>
): { tree: string } | undefined {
  const mine = entriesOf(repo, ours)
  const others = [entriesOf(repo, last), entriesOf(repo, theirs)]

  // A name that Git made up, as for a file against a folder, says that more than one file is involved.
  if (names.some((name) => !mine.has(name) && !others.some((side) => side.has(name)))) {
    return undefined
  }

  return withTempIndex((env) => {
    git(repo, ['read-tree', tree], { env })

    git(repo, ['update-index', '-z', '--index-info'], {
      env,
      input: names.map((name) => `${mine.get(name) ?? `0 ${'0'.repeat(40)}\t${name}`}\0`).join(''),
    })

    return { tree: line(repo, ['write-tree'], { env }) }
  })
}
