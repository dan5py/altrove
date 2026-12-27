import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'

import { commitOf, git, line } from '../handoff/src/git.ts'
import { checkRelease } from '../handoff/src/snapshot.ts'
import type { SavedJob, SavedRepo } from './jobs.ts'
import { count } from './layout.ts'

/**
 * Removes a job's folders from this computer. Git refuses for a worktree with changes, and branches stay if they
 * have commits that are only here. Says what is left. Safe to run again.
 */
export function takeApart(job: SavedJob): string[] {
  return [...job.repos.flatMap(removeWorktree), ...removeFolder(job)]
}

function removeWorktree({ source, mac, newBranch, baseRef }: SavedRepo): string[] {
  const current = existsSync(mac) ? line(mac, ['branch', '--show-current']) : newBranch
  if (existsSync(mac)) {
    try {
      checkRelease([mac])
      git(source, ['worktree', 'remove', mac])
    } catch (error) {
      return [`${mac} kept: ${(error as Error).message}`]
    }
  }

  const known = git(source, ['remote']).out.trim() ? '--remotes' : baseRef
  if (!known) return []

  return [...new Set([current, newBranch])].flatMap((branch) => {
    if (!branch || !commitOf(source, `refs/heads/${branch}`)) return []

    const own = Number(
      line(source, ['rev-list', '--count', `refs/heads/${branch}`, '--not', known])
    )
    if (own) {
      return [`${basename(source)}: branch ${branch} kept (${count(own, 'local-only commit')})`]
    }

    if (branch !== newBranch) return []

    const removed = git(source, ['branch', '--quiet', '-D', '--', branch], { ok: [0, 1] })
    if (removed.code === 0) return []

    return [`${basename(source)}: branch ${branch} kept (open in another folder)`]
  })
}

/** With several repositories, the folder that contained them. */
function removeFolder({ mac, repos }: SavedJob): string[] {
  if (repos.every((repo) => repo.mac === mac) || !existsSync(mac)) return []

  rmSync(join(mac, '.DS_Store'), { force: true })

  const files = readdirSync(mac)
  if (files.length) return [`${mac} kept: contains ${files.join(', ')}`]

  rmdirSync(mac)

  return []
}
