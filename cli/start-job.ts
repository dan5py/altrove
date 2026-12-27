import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { line } from '../handoff/src/git.ts'
import { adopt } from '../handoff/src/sync.ts'
import { groupOfProject, rememberGroup } from './config.ts'
import { notify } from './desktop.ts'
import { ensureImage } from './images.ts'
import { change, forget, load, update } from './jobs.ts'
import type { SavedJob } from './jobs.ts'
import { plain as printable } from './layout.ts'
import { order } from './node.ts'
import { groupOf, look } from './placement.ts'
import type { Placed } from './placement.ts'
import { prepareStation } from './prepare-station.ts'
import { asProblem, Problem } from './problem.ts'
import { checkBranch, knownStart, pin, plain, projectAt, startOf } from './project.ts'
import type { PinnedSetup, Project, Start } from './project.ts'
import { npmrcFor } from './registries.ts'
import { ensureAlias } from './stations.ts'
import { forgetClones, showInT3, titleInT3 } from './t3.ts'
import { takeApart } from './take-apart.ts'
import { requireGit } from './versions.ts'
import { checkout, launch, prepareCache, send } from './workspace.ts'

const BASE_IMAGE = 'station-base'

/** The gate of a node accepts no more when the job ends. */
const MOST_REPOS = 50

export interface JobRequest {
  /** Without it, the one of the current folder. */
  project?: Project
  /** T3 is waiting on the station, as if for a clone. It must not be restarted, and the caller launches the installs. */
  fromT3?: boolean
  /** Stops the job before the station is touched. Later the caller has to end it. */
  cancelled?: AbortSignal
  branch: string
  /** A station or a group of stations. */
  on: string | undefined
  /** Each is a branch, or `<repository>=<branch>`. */
  bases: string[]
  /** The repositories to take. None means all of them. */
  only: string[]
}

export interface StartedJob {
  job: SavedJob
  /** The name of its project in T3 Code. */
  title: string
  repos: { name: string; from: string; commit: string }[]
}

/** Starts a job for the project of this folder, on a free station. */
export async function startJob(request: JobRequest): Promise<StartedJob> {
  await requireGit()

  const { branch, fromT3 = false, cancelled } = request
  const project = askedProject(request)

  // Before a station is taken, because it can ask the user.
  const setup = project.setup && pin(project.setup)
  const npmrc = setup ? await npmrcFor(setup) : ''

  // The network of the two sides at the same time: the node on one, the repositories' remotes on the other.
  const starting = Promise.all(project.repos.map((repo) => startOf(repo, branch)))
  starting.catch(() => {})

  const title = titleInT3(project.folder)

  const { job, starts } = await onFirstFree(await findStations(project, request.on), (placed) => ({
    job: reserve(project, placed.station.name),
    project,
    setup,
    npmrc,
    title,
    placed,
    branch,
    starting,
    fromT3,
    cancelled,
  }))

  change(job, { ...job, starting: undefined })

  try {
    rememberGroup(project.folder, groupOf(job.station))
  } catch (error) {
    // The job is there. T3 would delete its folder after an error.
    console.error(`Station group not saved: ${(error as Error).message}`)
  }

  const repos = project.repos.map(({ name }, i) => {
    const { from, commit } = starts[i]!
    return { name, from, commit: commit.slice(0, 7) }
  })

  return { job, title, repos }
}

/** The project of this folder, with only the repositories and the bases that were asked for. */
function askedProject({ project = projectAt(process.cwd()), branch, bases, only }: JobRequest) {
  const checkName = (name: string) => {
    if (project.repos.some((repo) => repo.name === name)) return
    throw new Problem('NO_REPOSITORY', `No repo ${name} in ${project.name}`)
  }

  const chosen = bases.map((given) => {
    const [, repo, base] = /^([^=]+)=(.+)$/.exec(given) ?? [undefined, undefined, given]
    if (repo) checkName(repo)

    return { repo, base }
  })

  for (const name of only) checkName(name)

  const repos = project.repos
    .filter(({ name }) => !only.length || only.includes(name))
    .map((repo) => {
      const asked = chosen.findLast((base) => !base.repo || base.repo === repo.name)
      return { ...repo, base: asked?.base ?? repo.base }
    })

  for (const { source } of repos) {
    if (!existsSync(source)) throw new Problem('NO_FOLDER', `Repo folder missing: ${source}`)
  }

  if (repos.length > MOST_REPOS) {
    throw new Problem(
      'TOO_MANY_REPOS',
      `${repos.length} repos in ${project.name}: a job takes ${MOST_REPOS} at most\nChoose some with --only`
    )
  }

  checkBranch({ repos }, branch)

  return { ...project, repos }
}

/**
 * Tries the next station if a node refuses one. Somebody can have worked there without a job, and only the node sees that,
 * when it is about to empty it.
 */
async function onFirstFree(
  [placed, ...others]: Placed[],
  deliveryTo: (placed: Placed) => Delivery
): Promise<{ job: SavedJob; starts: Start[] }> {
  const delivery = deliveryTo(placed!)
  try {
    return { job: delivery.job, starts: await bringWork(delivery) }
  } catch (error) {
    const { code, message } = asProblem(error)
    if (code !== 'ORDER_REFUSED' || !others.length) throw error

    console.error(printable(`${message}\nTrying ${others[0]!.station.name}`))

    return onFirstFree(others, deliveryTo)
  }
}

/** The stations that can take the job, the best one first. */
async function findStations(project: Project, on: string | undefined): Promise<Placed[]> {
  const { placed, silent } = await look()
  if (placed.length) return choose(placed, project, on)
  if (silent.length) {
    throw new Problem('NODE_SILENT', ['No nodes reachable', ...silent].join('\n'))
  }

  throw new Problem('NO_STATION', 'No stations yet', ['create <name>'])
}

/** The station that was asked for, or the free ones of the project's group. */
function choose(placed: Placed[], project: Project, on: string | undefined): Placed[] {
  const busy = new Map(load().map((job) => [job.station, job]))
  const exact = placed.find(({ station }) => station.name === on)
  if (exact) {
    const job = busy.get(exact.station.name)
    if (job) {
      throw new Problem('STATION_BUSY', `Station ${on} is busy with ${job.project}`, [`done ${on}`])
    }

    if (exact.station.held) {
      throw new Problem('STATION_HELD', `Station ${on} is on hold`, [`done ${on}`])
    }

    return [exact]
  }

  const inGroup = groupFor(placed, project, on)
  const withoutJob = inGroup.filter(({ station }) => !busy.has(station.name))

  // One that is not empty can have a job of another computer.
  const free = withoutJob.filter(({ station }) => station.state !== 'used')
  if (!free.length) {
    const names = inGroup.map(({ station }) => station.name).join(', ')
    const used = withoutJob.find(({ station }) => !station.held)

    const hint = used
      ? `\n${used.station.name} is not empty, but its job is not on this computer\nIf it is over: --on ${used.station.name}`
      : ''

    throw new Problem('NO_FREE_STATION', `No free station in this group: ${names}${hint}`, ['list'])
  }

  return free.toSorted((a, b) => costOf(a, project) - costOf(b, project))
}

function groupFor(placed: Placed[], project: Project, on: string | undefined): Placed[] {
  const groups = [...new Set(placed.map(({ station }) => groupOf(station.name)))]
  const onlyGroup = groups.length === 1 ? groups[0] : undefined
  const group = on ?? groupOfProject(project.folder) ?? onlyGroup
  if (!group) {
    throw new Problem(
      'GROUP_NEEDED',
      `Several groups of stations\nAdd --on ${groups.join(' or --on ')} (first time only)`
    )
  }

  const inGroup = placed.filter(({ station }) => groupOf(station.name) === group)
  if (inGroup.length) return inGroup

  throw new Problem(
    'NO_STATION',
    `No station or group named ${group}\nGroups: ${groups.join(', ')}`,
    ['list']
  )
}

/** The lower, the sooner the station is ready. */
function costOf(placed: Placed, project: Project): number {
  const { station } = placed

  // A folder that an earlier job left here would stop the job. A station that is not clean can hold work that stops it.
  const hasFolder = existsSync(`${project.folder}.${station.name}`)
  const isDirty = station.state !== 'clean'
  const hasImage = station.image !== null && station.image !== BASE_IMAGE
  const needsReset = hasImage !== (project.setup?.image !== undefined)

  return (
    Number(hasFolder) * 8 + Number(isDirty) * 4 + Number(!station.running) * 2 + Number(needsReset)
  )
}

/** Remembers the job, so that no other one takes the station. */
function reserve(project: Project, station: string): SavedJob {
  const mac = `${project.folder}.${station}`
  if (existsSync(mac)) throw new Problem('FOLDER_EXISTS', `Local folder already exists: ${mac}`)

  const job: SavedJob = {
    id: randomUUID(),
    station,
    project: project.name,
    workspace: project.workspace,
    mac,
    startedAt: new Date().toISOString(),
    starting: process.pid,
    repos: project.repos.map(({ name, source, folder }) => ({
      name: `${station}-${plain(name)}`,
      source,
      folder,
      mac: project.several ? join(mac, name) : mac,
      baseRef: '',
    })),
  }

  update((jobs) => {
    if (!jobs.some((other) => other.station === station)) return [...jobs, job]
    throw new Problem('STATION_BUSY', `Station ${station} was just taken by another job`, ['list'])
  })

  return job
}

interface Delivery {
  job: SavedJob
  project: Project
  setup: PinnedSetup | undefined
  npmrc: string
  title: string
  placed: Placed
  branch: string
  starting: Promise<Start[]>
  fromT3: boolean
  cancelled: AbortSignal | undefined
}

/** Empties the station and puts the branch on both sides. After an error nothing of the job is left. */
async function bringWork(delivery: Delivery): Promise<Start[]> {
  const { job, project, setup, npmrc, title, placed, branch, starting, fromT3 } = delivery
  const cleaned = emptyStation(delivery)
  try {
    await cleaned

    await Promise.all([prepareCache(job), prepareStation(job.station, setup, npmrc)])

    const starts = await sendStarts(job, project, branch, starting)

    // Before the station has commits: a branch that cannot be made here must not leave it with work to save.
    job.repos.forEach((repo, i) => adopt(repo, repo.source, branch, starts[i]!.commit))

    // At the last moment, because a clone can fail there during a long transfer.
    if (!fromT3) await forgetClones(job)

    await checkout(
      job,
      starts.map(({ base }) => ({ branch, base }))
    )

    // With T3 later, once it has kept the clone: what an install leaves in a deleted folder would stop the reset.
    await Promise.all([fromT3 ? undefined : launch(job), showInT3(job, title)])

    return starts
  } catch (error) {
    const left = takeApart(job)

    // Ready for the next job again. If this fails, that job empties it, unless it finds commits that no remote has.
    await cleaned.then(() => order(placed.ssh, 'reset', job.station, '-', 'later')).catch(() => {})
    forget(job)

    const { code, message, next } = asProblem(error)
    throw new Problem(code, [message, ...left].join('\n'), next, { cause: error })
  }
}

async function emptyStation({ placed, setup, fromT3, cancelled }: Delivery): Promise<void> {
  const { ssh, station } = placed

  await ensureAlias(placed)

  const say = fromT3
    ? (text: string) => notify(station.name, `Job on ${station.name}`, text)
    : (text: string) => console.error(printable(text))

  const image = setup?.image
    ? await ensureImage(placed, { ...setup, image: setup.image }, say)
    : BASE_IMAGE

  // An image can take minutes. After the reset, T3 on the station no longer knows about the clone.
  if (cancelled?.aborted) {
    throw new Problem('CANCELLED', 'Canceled while building the image')
  }

  if (!station.running && station.state !== 'cleaning') {
    await order(ssh, 'start', station.name).catch((error: unknown) => {
      // The node refuses to start a station that a failed reset left empty, and the reset does not need it.
      if (station.state !== 'failed') throw error
    })
  }

  // One that had a job, also of another computer, is taken only on purpose. From T3 Code it was free when the user was
  // asked for the branch. A node that was not updated has no version, and does not know this word.
  const mustBeFree = (fromT3 || station.state !== 'used') && placed.version !== ''

  await order(ssh, 'reset', station.name, image, ...(mustBeFree ? ['free'] : []))
}

/** Sends to the station the commits that the work starts from. */
async function sendStarts(
  job: SavedJob,
  project: Project,
  branch: string,
  starting: Promise<Start[]>
): Promise<Start[]> {
  const keyOf = (i: number, { commit, baseRef }: Start) =>
    `${commit} ${line(job.repos[i]!.source, ['rev-parse', baseRef])}`

  // What this computer already has goes while the remotes are still answering. Usually that is all.
  const early = project.repos.map((repo, i) => {
    const known = knownStart(repo, branch)
    if (!known) return { key: undefined, going: Promise.resolve('') }

    const going = send(job.station, job.repos[i]!, known)
    going.catch(() => {})

    return { key: keyOf(i, known), going }
  })

  const starts = await starting

  await Promise.all(
    job.repos.map(async (repo, i) => {
      const start = starts[i]!
      Object.assign(repo, {
        baseRef: start.baseRef,
        newBranch: start.newBranch ? branch : undefined,
      })

      const { key, going } = early[i]!
      await going
      if (key !== keyOf(i, start)) await send(job.station, repo, start)
    })
  )

  return starts
}
