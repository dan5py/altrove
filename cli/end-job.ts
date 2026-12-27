import { existsSync } from 'node:fs'
import { z } from 'zod'

import { git, paths } from '../handoff/src/git.ts'
import { fetchRefs } from '../handoff/src/parcel.ts'
import { branchesOf, readSnapshot, takeSnapshot } from '../handoff/src/snapshot.ts'
import { quote } from '../handoff/src/station.ts'
import { restore } from '../handoff/src/sync.ts'
import { finishExchange, keepOtherBranches } from './finish.ts'
import { change, exclusively, forget, isAlive, jobOn, load, open, requireActive } from './jobs.ts'
import type { SavedJob, SavedRepo } from './jobs.ts'
import { look, place, release } from './placement.ts'
import type { Placed } from './placement.ts'
import { asProblem, Problem } from './problem.ts'
import { runningOn } from './run-there.ts'
import { onStation } from './run.ts'
import { archiveInT3, restoreInT3, settleThreads } from './t3.ts'
import { takeApart } from './take-apart.ts'

export const EndedJob = z.object({
  station: z.string(),
  state: z
    .enum(['free', 'forgotten'])
    .describe('forgotten: the station or the local repo was missing'),
  notes: z
    .array(z.string())
    .describe('What needs attention: what was kept locally, and what could not be cleaned up'),
})

export type EndedJob = z.output<typeof EndedJob>

/** Frees the station of a job, or one on hold. */
export async function freeStation(name: string | undefined, discard: boolean): Promise<EndedJob> {
  const hasJob = !name || load().some((job) => job.station === name)
  if (hasJob) return endJob(name, discard)

  const { ssh, station } = await place(name)
  if (!station.held) throw new Problem('NO_JOB', `No job on ${name}`, ['list'])

  // Without a proof the node refuses if anything there would be lost: this computer has no copy of it.
  await release(ssh, name, [], () => {})

  return { station: name, state: 'free', notes: [] }
}

/** Ends a job once this computer holds all its work, and frees its station. Safe to run again. */
export async function endJob(name: string | undefined, discard: boolean): Promise<EndedJob> {
  const job = jobOn(name)
  const { station } = job
  if (job.starting && isAlive(job.starting)) {
    throw new Problem('JOB_STARTING', `Job on ${station} is still starting`)
  }

  const lost = job.repos.filter(({ source }) => !existsSync(source)).map(({ source }) => source)
  if (lost.length) {
    if (!discard) {
      throw new Problem(
        'NO_FOLDER',
        `Local repo missing: ${lost.join(', ')}\nDrop the job: altrove done ${station} --discard`
      )
    }

    forget(job)

    const note = `any work left on ${station} is reported by its next job`

    return { station, state: 'forgotten', notes: [note] }
  }

  const placed = await stationOf(job, discard)
  if (!placed) {
    forget(job)

    return {
      station,
      state: 'forgotten',
      notes: [`${station} not found on any node, ${job.mac} kept`],
    }
  }

  const notes = [...(await giveBack(job, placed, discard)), ...putAway(job)]

  forget(job)

  return { station, state: 'free', notes }
}

/** Nothing when no node has it any more and the job can be forgotten. */
async function stationOf({ station }: SavedJob, discard: boolean): Promise<Placed | undefined> {
  const { placed, silent } = await look()
  const found = placed.find((candidate) => candidate.station.name === station)
  if (found) return found

  if (silent.length) {
    throw new Problem(
      'NODE_SILENT',
      [`Station ${station} not found, but some nodes are unreachable`, ...silent].join('\n')
    )
  }

  if (discard) return undefined

  throw new Problem(
    'NO_STATION',
    `Station ${station} not found on any node\nDrop the job: altrove done ${station} --discard`
  )
}

/** Has the node empty the station, after checking with it that nothing is lost. */
async function giveBack(
  job: SavedJob,
  { ssh, station }: Placed,
  discard: boolean
): Promise<string[]> {
  // Interrupted before the agent could get there: only this computer has something to put away.
  if (job.starting) return []

  // Interrupted at the end: the node had already agreed, or it is asked again with the same proof.
  if (job.finishing && station.state !== 'used') return []

  const proof = job.releaseProof ?? (await proofOf(job, discard))
  const notes: string[] = []

  // The reset stops T3 for a while. Something left in its lists is no reason to keep the station.
  if (station.state === 'used') {
    await Promise.all([
      settleThreads(job).catch((error: Error) => {
        notes.push(`T3 Code threads not settled: ${error.message}`)
      }),
      archiveInT3(job).catch((error: Error) => {
        notes.push(`T3 Code project not archived: ${error.message}`)
      }),
    ])
  }

  try {
    await release(ssh, job.station, proof, () =>
      change(job, { finishing: undefined, releaseProof: undefined })
    )
  } catch (error) {
    // The job goes on.
    if (asProblem(error).code === 'WORK_ON_STATION') await restoreInT3(job).catch(() => {})
    throw error
  }

  return notes
}

async function proofOf(job: SavedJob, discard: boolean): Promise<string[]> {
  if (await isFolderGone(job)) return abandon(job)
  if (!discard) requireNoCommand(job)

  return exclusively(job, () => secure(job, discard))
}

/** What a command writes after the last exchange would be lost, and nobody can tell which commands still write. */
function requireNoCommand({ station }: SavedJob): void {
  const commands = runningOn(station)
  if (!commands.length) return

  throw new Problem(
    'COMMAND_RUNNING',
    `Still running on ${station} with altrove run. Stop it first:\n${commands.map((command) => `  ${command}`).join('\n')}`
  )
}

/** T3 deletes the folder of a clone that is cancelled, also when a job has just started in it. */
async function isFolderGone(job: SavedJob): Promise<boolean> {
  const folders = job.repos.map(({ folder }) => quote(folder)).join(' ')
  const script = `for folder in ${folders}; do [ ! -e "$folder/.git" ] || exit 0; done; echo gone`

  return (await onStation(job.station, script)) === 'gone'
}

/** With nothing to exchange, there is nothing to prove. The node still refuses if the station holds other work. */
async function abandon(job: SavedJob): Promise<string[]> {
  exclusively(job, () => {
    requireActive(job)
    change(job, { finishing: true, releaseProof: [] })
  })

  // An exchange locks this folder with `flock`, which makes an empty file if there is none. The node takes it for work.
  const folder = quote(job.workspace)
  await onStation(job.station, `[ ! -f ${folder} ] || [ -s ${folder} ] || rm ${folder}`)

  return []
}

/** Makes sure that this computer holds everything of a job, and gives the proof the node checks. */
function secure(job: SavedJob, discard: boolean): string[] {
  requireActive(job)

  for (const repo of job.repos) if (!existsSync(repo.mac)) restore(repo, repo.source)

  const pair = open(job)
  finishExchange(pair, discard)

  const dirty = job.repos.flatMap(uncommitted)
  if (dirty.length) {
    throw new Problem(
      'UNCOMMITTED_CHANGES',
      `Uncommitted changes. Commit or stash first:\n${dirty.join('\n')}`
    )
  }

  // The proof is what the Mac holds, never what the station says: anything newer there makes the node refuse.
  const proof = job.repos.flatMap(({ name, mac, folder }) => {
    // The other branches of the station too, so that no commit made there is lost.
    const heads = `refs/altrove/${name}/heads`
    const from = pair.station.url(folder)
    fetchRefs(mac, from, `+refs/heads/*:${heads}/*`, ['--prune'])

    return [folder, takeSnapshot(mac).id, branchesOf(mac, heads)]
  })

  change(job, { finishing: true, releaseProof: proof })

  // Again, for one that has started meanwhile. From here on `altrove run` refuses.
  try {
    if (!discard) requireNoCommand(job)
  } catch (error) {
    change(job, { finishing: undefined, releaseProof: undefined })
    throw error
  }

  return proof
}

function uncommitted({ name, mac }: SavedRepo): string[] {
  // What the two sides agreed on, because `git status` here says nothing of a file ignored only on this computer, or
  // of a name that only changed case.
  const { head, index, files } = readSnapshot(mac, `refs/altrove/${name}/last`)

  const changed = [index, files].flatMap((tree) =>
    paths(mac, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', head, tree])
  )
  if (!changed.length) return []

  const list = [...new Set(changed)].map((path) => `  ${path}`)
  const isShown = git(mac, ['status', '--short']).out !== ''

  const hint = '  Hidden from git status: use git add -f, or git mv for case-only renames'

  return [[mac, ...list, ...(isShown ? [] : [hint])].join('\n')]
}

/** Removes what the job had on this computer. Says what stays. */
function putAway(job: SavedJob): string[] {
  const kept = job.starting ? [] : job.repos.flatMap(keepOtherBranches)
  return [...kept, ...takeApart(job)]
}
