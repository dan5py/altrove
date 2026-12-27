import {
  existsSync,
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { uptime } from 'node:os'

import { line } from './git.ts'

/** Starts the content of a lock made here. Git only looks at whether the file is there. */
const OURS = 'altrove '

/** The locks that this thread holds now. */
const held = new Set<string>()

function ownerOf(lock: string): number | undefined {
  try {
    const text = readFileSync(lock, 'utf8')
    return text.startsWith(OURS) ? Number(text.slice(OURS.length)) : undefined
  } catch {
    return undefined
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Whether the lock of an index is there and belongs to somebody else. */
export function isLockedByOthers(lock: string): boolean {
  if (held.has(lock)) return false

  clearAbandoned(lock)

  return existsSync(lock)
}

/**
 * Removes a lock that a process of ours left when it was stopped, or Git would refuse to work there until he removes it
 * by hand. Only one of our processes at a time can be here, because an exchange holds the lock of its job on the Mac and
 * the one of the folder on the station.
 */
function clearAbandoned(lock: string): void {
  const owner = ownerOf(lock)
  if (owner === undefined) return

  // One of this same process that is not held is one that could not be removed.
  const isAtWork = owner !== process.pid && isAlive(owner) && !isFromBeforeRestart(lock)
  if (isAtWork) return

  // Read again, because Git can have taken the place of a lock that has just gone.
  if (ownerOf(lock) === owner) rmSync(lock, { force: true })
}

/** After a restart another program can have the same id. */
function isFromBeforeRestart(lock: string): boolean {
  const made = statSync(lock, { throwIfNoEntry: false })?.mtimeMs
  return made !== undefined && Date.now() - made > uptime() * 1000
}

export function indexOf(repo: string) {
  return line(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])
}

export interface LockedIndex {
  /** Where to write the index that takes the place of the current one. */
  next: string
  replace(): void
}

/**
 * Keeps Git from changing the index, as Git itself does, while `use` works on the repository: `git add` and
 * `git commit` fail with a message, and nothing that he stages is lost. Gives nothing if somebody else has the lock.
 */
export function withLockedIndex<T>(repo: string, use: (index: LockedIndex) => T): T | undefined {
  const index = indexOf(repo)
  const lock = `${index}.lock`
  const next = `${index}.altrove-${process.pid}`
  if (!take(lock, `${next}-lock`)) return undefined

  held.add(lock)

  // He can remove the lock by hand, and then the one that is there is of Git.
  const isOurs = () => ownerOf(lock) === process.pid

  const replace = () => {
    if (!isOurs()) throw new Error(`Somebody removed ${lock} during the sync`)
    renameSync(next, index)
  }

  try {
    return use({ next, replace })
  } finally {
    try {
      rmSync(next, { force: true })
    } finally {
      held.delete(lock)
      if (isOurs()) rmSync(lock, { force: true })
    }
  }
}

/** With a link, because a lock without its owner, for the moment between creation and writing, could stay for ever. */
function take(lock: string, draft: string): boolean {
  // One removal and no more: right after it, the lock that is there can be the one of Git.
  clearAbandoned(lock)

  writeFileSync(draft, `${OURS}${process.pid}`)

  try {
    linkSync(draft, lock)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  } finally {
    try {
      rmSync(draft, { force: true })
    } catch {
      // The next one overwrites it. An error here would leave the lock without anybody to release it.
    }
  }
}
