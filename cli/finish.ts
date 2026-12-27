import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

import { applySnapshot } from '../handoff/src/apply.ts'
import { git, hasBranchLike, line } from '../handoff/src/git.ts'
import { checkRelease, isBranchName, readSnapshot, record } from '../handoff/src/snapshot.ts'
import { sync } from '../handoff/src/sync.ts'
import type { Job } from '../handoff/src/sync.ts'
import type { SavedRepo } from './jobs.ts'
import { plain } from './layout.ts'
import { Problem } from './problem.ts'

function align(job: Job): void {
  for (let attempt = 0; attempt < 4; attempt++) {
    const results = sync(job)
    for (const { name, mac } of job.repos) {
      const result = results[name]
      if (!result) throw new Problem('NO_FOLDER', `Local folder missing: ${mac}`)
      if (result.state === 'conflict') {
        throw new Problem('CONFLICT', `Conflict in ${basename(mac)}: resolve it first`, [
          `sync ${mac}`,
        ])
      }

      if (result.state === 'waiting') {
        throw new Problem('WAITING', `Cannot end the job yet: ${result.reason}`)
      }
    }

    if (Object.values(results).every((result) => result.state === 'aligned')) return
  }

  throw new Problem('FILES_CHANGING', 'Files still changing\nStop editing and retry')
}

/** Call under the job lock. Save every repository before clearing the first one. */
export function finishExchange(job: Job, discard: boolean): void {
  align({ ...job, releasing: true })

  if (!discard) return

  const attempt = randomUUID()

  const copies = job.repos.flatMap(({ mac, name }) => {
    const kept = readSnapshot(mac, `refs/altrove/${name}/last`)
    const tree = line(mac, ['rev-parse', `${kept.head}^{tree}`])
    if (tree === kept.files && tree === kept.index) return []

    const ref = `refs/altrove/discarded/${attempt}/${name}`
    git(mac, ['update-ref', '--no-deref', ref, kept.id, ''])

    const clean = record(mac, { branch: kept.branch, head: kept.head, index: tree, files: tree })

    return [{ mac, ref, kept, clean }]
  })

  if (!copies.length) return

  checkRelease(job.repos.map((repo) => repo.mac))

  for (const { mac, ref, kept, clean } of copies) {
    // At once, because a later step can fail and the copy must be found all the same.
    console.error(
      `Discarded changes of ${basename(mac)} saved in ${ref}\nShow a file: git show ${ref}:<file>\n`
    )

    const result = applySnapshot(mac, kept, clean, kept)
    if (!result.done) {
      throw new Problem('NOT_DISCARDED', `Cannot discard changes in ${mac} (${result.reason})`)
    }
  }

  align({ ...job, releasing: true })
}

/** Gives a name on this computer to the commits that an agent made on other branches. */
export function keepOtherBranches({ name, source, mac }: SavedRepo): string[] {
  const under = `refs/altrove/${name}/heads/`
  const current = existsSync(mac) ? line(mac, ['branch', '--show-current']) : ''

  const refs = line(source, ['for-each-ref', '--format=%(refname)', under]).split('\n')

  return refs.filter(Boolean).flatMap((ref) => {
    const branch = ref.slice(under.length)
    const unknown = line(source, ['rev-list', '--count', ref, '--not', '--remotes', '--branches'])
    if (branch === current || unknown === '0') return []

    // The name can be taken, also by a branch such as `feat` for `feat/search`.
    const commit = line(source, ['rev-parse', '--short', ref])
    const other = `${branch.replaceAll('/', '-')}-${name}-${commit}`
    const names = [branch, other, `agent-${name}-${commit}`].filter(isBranchName)

    const kept = names.find(
      (free) =>
        !hasBranchLike(source, free) &&
        git(source, ['branch', '--no-track', '--', free, ref], { ok: [0, 128] }).code === 0
    )
    if (!kept) {
      throw new Problem(
        'BRANCH_NOT_KEPT',
        `Cannot create a branch for the agent's commits on ${plain(branch)}\nCommits kept in ${ref} of ${source}`
      )
    }

    return [`${basename(source)}: agent commits on ${plain(branch)} saved to branch ${kept}`]
  })
}
