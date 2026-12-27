import { basename } from 'node:path'
import { z } from 'zod'

import { signUnpublished } from '../handoff/src/sign.ts'
import { sync } from '../handoff/src/sync.ts'
import type { JobResult, RepoResult } from '../handoff/src/sync.ts'
import { exclusively, find, noteResults, open, requireActive } from './jobs.ts'
import type { SavedJob } from './jobs.ts'
import { plain, report } from './layout.ts'
import { Problem } from './problem.ts'

/** What an exchange did to one repository. */
export const Outcome = z.object({
  name: z.string(),
  folder: z.string(),
  state: z.enum(['aligned', 'to-mac', 'to-station', 'merged', 'waiting', 'conflict']),
  message: z.string(),
})

export type Outcome = z.output<typeof Outcome>

/** Exchanges now, without waiting for the background one. */
export function exchange(folder: string | undefined): Outcome[] {
  const { job } = find(folder)

  const results = exclusively(job, () => {
    requireActive(job)
    return sync(open(job))
  })
  if (!Object.keys(results).length) {
    throw new Problem(
      'NO_FOLDER',
      `Local folder missing: ${job.mac}\naltrove done restores it first, and stops on uncommitted changes`,
      [`done ${job.station}`]
    )
  }

  noteResults(job, results, true)

  return outcomesOf(job, results)
}

export interface Resolved {
  outcomes: Outcome[]
  /** The agent has changed the same files again since he looked, so there is another conflict. */
  isNewConflict: boolean
}

/** Ends conflicts: what both sides changed is taken from here, everything else from both. */
export function resolve(folder: string | undefined): Resolved {
  const { job, repo } = find(folder)
  const settled = new Map<string, string>()
  for (const { name, conflict } of repo ? [repo] : job.repos) {
    if (conflict) settled.set(name, conflict)
  }

  if (!settled.size) throw new Problem('NO_CONFLICT', 'No conflict to resolve')

  const results = exclusively(job, () => {
    requireActive(job)
    return sync(open(job), undefined, settled)
  })

  const isNewConflict = [...settled].some(([name, theirs]) => {
    const result = results[name]
    return result?.state === 'conflict' && result.theirs !== theirs
  })

  noteResults(job, results, true)

  return { outcomes: outcomesOf(job, results), isNewConflict }
}

/** Signs the commits that no remote has yet. Gives how many, by folder. */
export function sign(folder: string | undefined): { folder: string; signed: number }[] {
  const { job, repo } = find(folder)
  const repos = repo ? [repo] : job.repos

  return repos.map(({ mac }) => ({ folder: mac, signed: signUnpublished(mac) }))
}

export function outcomesOf(job: SavedJob, results: JobResult): Outcome[] {
  return job.repos.flatMap(({ name, folder, mac }) => {
    const result = results[name]
    if (!result) return []

    const message = describe(result, mac)

    return [{ name: basename(folder), folder: mac, state: result.state, message }]
  })
}

/** One line per different answer, with the repositories it is about. */
export function summaryOf(outcomes: Outcome[]): string {
  // "aligned" only matters if there is nothing else to say.
  const news = outcomes.filter(({ state }) => state !== 'aligned')
  const byMessage = Map.groupBy(news.length ? news : outcomes, ({ message }) => message)

  return [...byMessage]
    .map(([message, some]) => {
      const names = some.map(({ name }) => name).join(', ')
      return some.length === outcomes.length ? message : `${names}: ${message}`
    })
    .map(plain)
    .join('\n')
}

function describe(result: RepoResult, mac: string): string {
  switch (result.state) {
    case 'aligned':
      return 'Up to date'
    case 'to-mac':
      return 'Pulled changes from the station'
    case 'to-station':
      return 'Pushed changes to the station'
    case 'merged':
      return 'Merged changes on both sides'
    case 'waiting':
      return `Waiting: ${result.reason}`
    case 'conflict':
      return describeConflict(result, mac)
  }
}

type Conflict = Extract<RepoResult, { state: 'conflict' }>

function describeConflict({ kind, paths, theirs }: Conflict, mac: string): string {
  // The name that Git makes up for a file against a folder.
  const isFolder = paths.some((path) => /~[0-9a-f]{40}$/.test(path))
  const command = `altrove resolve ${mac}`

  const { what, remedy } = {
    files: isFolder
      ? {
          what: 'file on one side, folder on the other',
          remedy: ['rename one'],
        }
      : {
          what: 'same lines changed on both sides',
          remedy: ['keep the local lines (edit them first if needed):', command],
        },
    history: {
      what: 'new commits or another branch on both sides',
      remedy: ["keep the local commits and move the station's to a new branch:", command],
    },
    branch: {
      what: 'agent switched to something that cannot be checked out here',
      remedy: [
        `for an existing branch, switch to it in ${mac}`,
        'otherwise, have the agent switch back',
      ],
    },
    'would-overwrite': {
      what: 'files ignored by Git in the way',
      remedy: ['move them away'],
    },
  }[kind]

  return report(`Conflict: ${what}`, [
    ['Status', 'nothing overwritten'],
    [kind === 'branch' ? 'Branch' : 'Files', paths],
    ['Compare', `git -C ${mac} diff ${theirs}`],
    ['Resolve', remedy],
  ])
}
