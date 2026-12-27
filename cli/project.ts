import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { z } from 'zod'

import { commitOf, git, line } from '../handoff/src/git.ts'
import { foldersWithGroup, groupOfProject } from './config.ts'
import { load } from './jobs.ts'
import { readJson } from './json-file.ts'
import { groupOf } from './placement.ts'
import { Problem } from './problem.ts'
import { runGit } from './run.ts'
import { foldersInT3 } from './t3.ts'

/** A path inside the folder of the file. A project can come from anybody, and must not name other files of this computer. */
const Inside = z
  .string()
  .transform((path) => path.replace(/^\.\//, '').replace(/\/+$/, ''))
  .refine(
    (path) => /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(path) && !/(^|\/)\.\.?(\/|$)/.test(path),
    {
      error: 'Must be a path inside the project, with letters, digits and . _ -',
    }
  )

const Image = z.strictObject({
  /** A folder with setup.sh, which prepares the image, and optionally job.sh, which runs when a job starts. */
  recipe: Inside,
  /** Limits of the build, in GiB. */
  memory: z.number().int().positive().max(64).optional(),
  disk: z.number().int().positive().max(100).optional(),
  /** What the search for secrets finds and can stay in the image, as regular expressions. */
  allow: z.array(z.string().regex(/^[^\n]+$/)).optional(),
})

/** What the stations need for a project. */
const Setup = z.object({
  image: z.union([Inside.transform((recipe) => ({ recipe })), Image]).optional(),
  /** Private npm registries, by the scope of their packages. */
  registries: z
    .record(
      z.string().regex(/^@[a-z0-9~-][a-z0-9._~-]*$/),
      z
        .string()
        .regex(
          /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w.~-]+)*\/?$/i,
          'Must be an https address without a query'
        )
    )
    .optional(),
  /** A file with rules for the agents that count on a station. */
  rules: Inside.optional(),
})

/** What a project can say about itself in `.altrove.json`. Most need no file at all. */
const ProjectFile = Setup.extend({
  /** Several repositories that are worked on together, as folders next to this file. */
  repos: z
    .record(
      z.string().regex(/^(?!\.\.?$)[^/\\]+$/, 'Must be a folder next to this file'),
      z.object({ base: z.string().optional() })
    )
    .optional(),
  /** The branch new work starts from. Without it, the default branch of the remote. */
  base: z.string().optional(),
  /** Where the project is on the station. */
  workspace: z.string().optional(),
  /** A folder next to this file whose own `.altrove.json` says what the stations need. */
  from: Inside.optional(),
})

export type ProjectImage = z.output<typeof Image>

export interface ProjectSetup {
  /** The repository that says it. */
  folder: string
  image: ProjectImage | undefined
  registries: Record<string, string>
  rules: string | undefined
}

/** The setup as in one commit, also if the user commits again while the job starts. */
export interface PinnedSetup extends ProjectSetup {
  commit: string
}

export interface ProjectRepo {
  name: string
  source: string
  folder: string
  base: string | undefined
}

export interface Project {
  name: string
  folder: string
  setup: ProjectSetup | undefined
  workspace: string
  several: boolean
  repos: ProjectRepo[]
}

const FILE = '.altrove.json'

function above(folder: string, name: string): string | undefined {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, name))) return at
    if (at === dirname(at)) return undefined
  }
}

/** The repository's main folder, also from inside one of its worktrees. */
function mainFolder(folder: string): string | undefined {
  const found = git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    ok: [0, 128],
  })
  if (found.code !== 0) return undefined

  const store = found.out.trim()

  // The store of a submodule is inside the one of the repository that contains it.
  return basename(store) === '.git'
    ? dirname(store)
    : line(folder, ['rev-parse', '--show-toplevel'])
}

/** For folders on the station and names of refs. The gate accepts only these characters. */
export const plain = (name: string) => name.replace(/[^A-Za-z0-9._-]+|\.{2,}|\.lock$|\.$/g, '-')

/** The project of a folder: the nearest group of repositories, or the repository itself. */
export function projectAt(folder: string): Project {
  const { main, file } = describe(sourceOf(folder))
  if (!main) throw new Problem('NO_REPOSITORY', `Not a Git repo: ${folder}`)

  const name = basename(main)
  const workspace = file.workspace ?? `/home/ubuntu/code/${plain(name)}`
  checkWorkspace(workspace)

  const project = { name, folder: main, setup: setupOf(main, file), workspace }
  if (!file.repos) {
    const repos = [{ name, source: main, folder: workspace, base: file.base }]
    return { ...project, several: false, repos }
  }

  for (const each of Object.keys(file.repos)) checkInside(main, each)

  checkNames(main, Object.keys(file.repos))

  const repos = Object.entries(file.repos).map(([each, { base }]) => ({
    name: each,
    source: join(main, each),
    folder: `${workspace}/${plain(each)}`,
    base: base ?? file.base,
  }))

  return { ...project, several: true, repos }
}

function setupOf(folder: string, file: z.output<typeof ProjectFile>): ProjectSetup | undefined {
  const { from } = file
  const own = [file.image, file.registries, file.rules].some((value) => value !== undefined)
  if (from === undefined) return own ? checkedSetup(folder, file) : undefined

  const said = join(folder, FILE)
  if (own) {
    throw new Problem(
      'BAD_FILE',
      `${said}: with "from", image, registries and rules go in that project`
    )
  }

  const other = join(folder, from)

  checkInside(folder, from)

  if (existsSync(join(other, FILE))) return checkedSetup(other, fileOf(other))

  throw new Problem('BAD_FILE', `${said}: no ${FILE} in ${from}`)
}

/** Not through a link either: a job sends these folders to a station, and somebody else can have written the file. */
function checkInside(folder: string, name: string): void {
  const path = join(folder, name)
  if (!existsSync(path) || realpathSync(path) === join(realpathSync(folder), name)) return

  throw new Problem('BAD_FILE', `${path} is a link: ${FILE} accepts only folders next to it`)
}

/** Two repositories in the same folder of a station would overwrite each other. */
function checkNames(folder: string, names: string[]): void {
  for (const same of Map.groupBy(names, plain).values()) {
    if (same.length === 1) continue

    throw new Problem(
      'BAD_FILE',
      `${join(folder, FILE)}: ${same.join(' and ')} would have the same name on a station\nRename one`
    )
  }
}

function checkedSetup(folder: string, file: z.output<typeof Setup>): ProjectSetup {
  const { image, registries = {}, rules } = file

  // What goes to a node or a station is what is committed: never an edit in progress or an ignored file, such as a .env.
  if (mainFolder(folder) !== realpathSync(folder)) {
    throw new Problem('BAD_FILE', `Not a Git repo: ${folder}\nNeeded by its ${FILE}`)
  }

  return { folder, image, registries, rules }
}

/** Refuses an edit of the file that is not committed: the stations would get only a part of what it says. */
export function pin(setup: ProjectSetup): PinnedSetup {
  const { folder } = setup
  const commit = commitOf(folder, 'HEAD')
  const committed = commit && git(folder, ['show', `${commit}:${FILE}`], { ok: [0, 128] })
  if (!committed || committed.out !== readFileSync(join(folder, FILE), 'utf8')) {
    throw new Problem('NOT_COMMITTED', `Commit first: ${join(folder, FILE)}`)
  }

  return { ...setup, commit }
}

export function checkWorkspace(workspace: string): void {
  if (/^\/[A-Za-z0-9./_-]{1,150}$/.test(workspace)) return

  throw new Problem(
    'BAD_WORKSPACE',
    `Invalid station folder: ${workspace}\nStart with /, then at most 150 letters, digits and . / _ -`
  )
}

/** One repository by itself, even if it belongs to a group, in the given folder of the station. */
export function repositoryAt(folder: string, workspace: string): Project {
  checkWorkspace(workspace)

  const project = projectAt(folder)
  const main = mainFolder(folder)
  const repo = project.repos.find(({ source }) => source === main)
  if (!repo) throw new Problem('NO_REPOSITORY', `Not a Git repo: ${folder}`)

  const repos = [{ ...repo, folder: workspace }]

  return { ...project, folder: repo.source, workspace, several: false, repos }
}

/** The stations that a repository uses, if it had a job already. */
export function groupOfRepository({ folder }: Pick<Project, 'folder'>): string | undefined {
  // A group of repositories comes first: `altrove job` remembers its stations under its folder.
  return groupOfProject(projectAt(folder).folder) ?? groupOfProject(folder)
}

/** The projects of this computer that can have a job: the ones in T3 Code and the ones that had a job already. */
export function knownProjects(): { name: string; folder: string; group: string | undefined }[] {
  const projects = new Map<string, Project>()

  for (const folder of [...foldersHere(), ...foldersWithGroup()]) {
    if (!existsSync(folder)) continue

    try {
      const project = projectAt(folder)
      projects.set(project.folder, project)
    } catch {
      // Not a repository, or with a `.altrove.json` that `altrove job` explains.
    }
  }

  return [...projects.values()].map(({ name, folder, repos }) => {
    // A repository can have had jobs of its own, from T3 Code.
    const groups = [folder, ...repos.map(({ source }) => source)].map(groupOfProject)
    return { name, folder, group: groups.find((group) => group !== undefined) }
  })
}

/** The database of T3 can change shape. */
function foldersHere(): string[] {
  try {
    return foldersInT3()
  } catch {
    return []
  }
}

/** Stations are grouped to keep the work of different clients apart. Only the terminal can move a project. */
export function checkGroup(project: Project, station: string): void {
  const { folder } = project
  const group = groupOfRepository(project)
  if (group === undefined || group === groupOf(station)) return

  throw new Problem(
    'OTHER_GROUP',
    // A station reads this too, and the names of the other groups are not its business.
    `${basename(folder)} is tied to another group of stations, not ${groupOf(station)}\nTo move it, in its folder: altrove job <branch> --on ${station}`
  )
}

export function checkBranch({ repos }: Pick<Project, 'repos'>, branch: string): void {
  const { code } = git(repos[0]!.source, ['check-ref-format', '--branch', branch], {
    ok: [0, 1, 128],
  })
  if (code !== 0) throw new Problem('BAD_BRANCH', `Invalid branch name: ${branch}`)
}

/** The folder a job was started from, if this is the one of a job. */
function sourceOf(folder: string): string {
  const job = load().find(({ mac }) => `${folder}/`.startsWith(`${mac}/`))
  if (!job) return folder

  const { source } = job.repos[0]!

  return job.repos.length > 1 ? dirname(source) : source
}

const fileOf = (folder: string) => readJson(join(folder, FILE), ProjectFile, {})

/** The main folder of a project, and what its file says. */
function describe(from: string): { main: string | undefined; file: z.output<typeof ProjectFile> } {
  const nearest = above(from, FILE)
  const around = mainFolder(from)

  // A group of repositories can be inside another repository, such as one for the whole home folder.
  const isInGroup = !!around && !!nearest?.startsWith(around + sep) && !!fileOf(nearest).repos
  const repo = isInGroup ? undefined : around

  const described = above(repo ?? from, FILE)
  if (!described) return { main: repo, file: {} }

  const file = fileOf(described)
  if (!repo || described === repo) return { main: described, file }

  // A repository inside a group's folder that the group does not list is a project of its own.
  const isListed = !!file.repos && dirname(repo) === described && basename(repo) in file.repos

  return isListed ? { main: described, file } : { main: repo, file: {} }
}

export interface Start {
  commit: string
  /** The branch the work is compared with, and the ref that has it on the Mac. */
  base: string
  baseRef: string
  from: string
  newBranch: boolean
}

const hasRemote = (source: string) => git(source, ['remote']).out.split('\n').includes('origin')

function baseOf({ source, base }: ProjectRepo, remote: boolean): string {
  if (base) return base
  if (!remote) return line(source, ['symbolic-ref', 'HEAD']).replace(/^refs\/heads\//, '')

  const head = line(source, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], { ok: [0, 1] })

  return head.replace(/^refs\/remotes\/origin\//, '')
}

interface Branches {
  /** Where new work starts, unless the user chooses another of `bases`. */
  base: string
  bases: string[]
  /** Those that a job can take up. */
  branches: string[]
}

/** The same for all the repositories of a project. The base is empty if each has its own. */
export function branchesOfProject(project: Project): Branches {
  const repos = project.repos.filter(({ source }) => existsSync(source))
  const each = repos.map(branchesFor)
  const [first, ...others] = each
  if (!first) return { base: '', bases: [], branches: [] }

  // One that is open in a repository cannot have a job, even if the others have it too.
  const open = new Set(repos.flatMap(({ source }) => [...branchesInUse(source)]))
  const branches = new Set(each.flatMap((repo) => repo.branches))

  return {
    base: others.every(({ base }) => base === first.base) ? first.base : '',
    bases: first.bases.filter((name) => others.every(({ bases }) => bases.includes(name))),
    branches: [...branches].filter((name) => !open.has(name)),
  }
}

/** The branches to choose from, the last used first. */
export function branchesFor(repo: ProjectRepo): Branches {
  const { source } = repo
  const remote = hasRemote(source)
  const base = baseOf(repo, remote)
  const local = namesUnder(source, 'refs/heads/')
  const there = namesUnder(source, 'refs/remotes/origin/')
  const inUse = branchesInUse(source)
  const branches = [...new Set([...local, ...there])]

  return {
    base,
    // As in `knownStart`: with a remote, new work starts from what is there.
    bases: remote ? there : local,
    branches: branches.filter((name) => name !== base && !inUse.has(name)),
  }
}

function namesUnder(source: string, prefix: string): string[] {
  const refs = line(source, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname)',
    prefix,
  ])

  return refs
    .split('\n')
    .map((ref) => ref.slice(prefix.length))
    .filter((name) => name && name !== 'HEAD')
}

/** The branches that a folder has checked out. Git does not allow the same one in two. */
function branchesInUse(source: string): Set<string> {
  const worktrees = git(source, ['worktree', 'list', '--porcelain']).out
  return new Set([...worktrees.matchAll(/^branch refs\/heads\/(.+)$/gm)].map(([, name]) => name!))
}

/** Where the branch of a job starts, as far as this computer knows: the user's own branch, the remote's, or the base. */
export function knownStart(repo: ProjectRepo, branch: string): Start | undefined {
  const { source } = repo
  const remote = hasRemote(source)
  const base = baseOf(repo, remote)
  const baseRef = remote ? `refs/remotes/origin/${base}` : `refs/heads/${base}`
  if (!base || !commitOf(source, baseRef)) return undefined

  const own = commitOf(source, `refs/heads/${branch}`)
  if (own) return { commit: own, base, baseRef, from: 'local branch', newBranch: false }

  const there = remote && commitOf(source, `refs/remotes/origin/${branch}`)
  if (there) return { commit: there, base, baseRef, from: `origin/${branch}`, newBranch: true }

  return { commit: commitOf(source, baseRef), base, baseRef, from: base, newBranch: true }
}

/** The same, after asking the remote what is new. */
export async function startOf(repo: ProjectRepo, branch: string): Promise<Start> {
  const { source } = repo
  if (branchesInUse(source).has(branch)) {
    throw new Problem(
      'BRANCH_IN_USE',
      `Branch ${branch} checked out in another folder of ${source}`
    )
  }

  if (line(source, ['rev-parse', '--is-shallow-repository']) === 'true') {
    throw new Problem(
      'SHALLOW_REPOSITORY',
      `Shallow repo: ${source}\nRun there: git fetch --unshallow`
    )
  }

  if (hasRemote(source)) await fetchStart(repo, branch)

  const start = knownStart(repo, branch)
  if (!start) throw new Problem('NO_BASE', `No base branch found in ${source}`)

  return start
}

async function fetchStart(repo: ProjectRepo, branch: string): Promise<void> {
  const { name, source } = repo
  if (!baseOf(repo, true)) await runGit(source, ['remote', 'set-head', 'origin', '--auto'])

  const base = baseOf(repo, true)
  try {
    // One request for both branches. The pattern is what makes a branch that is not there yet acceptable.
    await runGit(source, [
      'fetch',
      '--quiet',
      '--prune',
      'origin',
      `+refs/heads/${base}:refs/remotes/origin/${base}`,
      `+refs/heads/${branch}*:refs/remotes/origin/${branch}*`,
    ])
  } catch (error) {
    const { message } = error as Error
    if (!/couldn't find remote ref/.test(message)) {
      throw new Problem('REMOTE_FAILED', `Fetch failed for ${name}: ${message}`)
    }

    throw new Problem(
      'NO_BASE',
      `Base branch ${base} not found on the remote of ${name}\nChoose another one: --base ${name}=<branch>`
    )
  }
}
