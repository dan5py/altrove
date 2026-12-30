import { spawnSync } from 'node:child_process'

import { GIT_PRIVATE } from './ssh.ts'

export class GitError extends Error {}

export interface GitOptions {
  env?: Record<string, string>
  input?: string
  /** Exit codes that are a normal answer. Anything else throws. */
  ok?: number[]
}

// Content that comes from a station must not run anything on the Mac. With untracked files hidden in the user's
// configuration, `git worktree remove` would delete them without asking. The last three make Git compare everything it
// knows of a file before it takes it as unchanged, whatever the user's configuration says.
const SAFE = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'status.showUntrackedFiles=normal',
  '-c',
  'core.trustctime=true',
  '-c',
  'core.checkStat=default',
  '-c',
  'core.ignoreStat=false',
  // After a fetch Git would clean the repository in the background, and remove folders where the next command is about to
  // write. The commands of the user and of the agent still clean it.
  '-c',
  'maintenance.auto=false',
]

export function git(
  repo: string,
  args: string[],
  options: GitOptions = {}
): { code: number; out: string } {
  const { env = {}, input, ok = [0] } = options

  const run = spawnSync('git', [...SAFE, '-C', repo, ...args], {
    encoding: 'utf8',
    // Only stations are reached from here.
    env: { ...process.env, ...GIT_PRIVATE, ...env },
    input,
    maxBuffer: 256 * 1024 * 1024,
  })
  if (run.error) throw run.error

  const code = run.status ?? -1
  if (!ok.includes(code)) {
    const command = args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c')
    throw new GitError(`git ${command} failed (${code}) in ${repo}: ${run.stderr.trim()}`)
  }

  return { code, out: run.stdout }
}

export function line(repo: string, args: string[], options?: GitOptions): string {
  return git(repo, args, options).out.trim()
}

/** The commit of a ref, or an empty text. `for-each-ref` would also find the branches below that name. */
export function commitOf(repo: string, ref: string): string {
  return line(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { ok: [0, 1] })
}

const onDisk = (branch: string) => branch.normalize('NFD').toUpperCase().toLowerCase()

/**
 * Whether there is a branch that has this name on some disk: on the one of a Mac `MAIN` is also `main`, and Git would let
 * the new one take its place. The option of Git to ignore case knows only the English letters.
 */
export function hasBranchLike(repo: string, name: string): boolean {
  const branches = line(repo, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'])

  return branches.split('\n').some((branch) => onDisk(branch) === onDisk(name))
}

export function paths(repo: string, args: string[], options?: GitOptions): string[] {
  return git(repo, args, options).out.split('\0').filter(Boolean)
}
