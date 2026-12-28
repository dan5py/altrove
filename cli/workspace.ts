import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { WAIT_FOR_SETUP } from '../handoff/src/delivery.ts'
import { git, line } from '../handoff/src/git.ts'
import { ROOT } from '../handoff/src/root.ts'
import { GIT_PRIVATE, PRIVATE } from '../handoff/src/ssh.ts'
import { quote } from '../handoff/src/station.ts'
import { isAlive } from './jobs.ts'
import type { SavedJob, SavedRepo } from './jobs.ts'
import { Problem } from './problem.ts'
import type { Start } from './project.ts'
import { onStation, run, runGit } from './run.ts'

const PREPARE = readFileSync(join(ROOT, 'handoff/src/prepare.sh'), 'utf8')

/** Where a station keeps its copy of a repository. Two projects can have the same name. */
function copyOf({ source }: SavedRepo) {
  return `/keep/cache/git/${basename(source)}-${createHash('sha256').update(source).digest('hex').slice(0, 8)}.git`
}

/**
 * The code comes from here, so the station needs no access to the remotes. It goes to a copy that the station
 * keeps, so that only new commits travel: the project's folder is empty at every job.
 */
export async function prepareCache(saved: SavedJob): Promise<void> {
  const copies = saved.repos.map((repo) => {
    const copy = quote(copyOf(repo))
    const folder = quote(repo.folder)

    return `if [ ! -d ${copy} ]; then
      temp=$(mktemp -d ${copy}.XXXXXXXX)
      git init -q --bare "$temp"
      if [ -d ${folder}/.git ]; then git -C "$temp" fetch -q ${folder} '+refs/*:refs/image/*'; fi
      mv "$temp" ${copy}
    fi`
  })

  await onStation(saved.station, ['set -e', 'mkdir -p /keep/cache/git', ...copies].join('\n'))
}

export function send(
  name: string,
  repo: SavedRepo,
  { commit, baseRef }: Pick<Start, 'commit' | 'baseRef'>
) {
  return runGit(
    repo.source,
    [
      'push',
      '--quiet',
      `${name}:${copyOf(repo)}`,
      `+${baseRef}:refs/altrove/base`,
      `+${commit}:refs/altrove/start`,
    ],
    GIT_PRIVATE
  )
}

export async function checkout(
  saved: SavedJob,
  starts: { branch: string; base: string }[]
): Promise<void> {
  const steps = saved.repos.map((repo, i) => {
    const { base, branch } = starts[i]!
    const folder = quote(repo.folder)
    const copy = quote(copyOf(repo))
    const baseRefs = quote(`+refs/altrove/base:refs/remotes/origin/${base}`)
    const url = addressOf(repo)
    const addRemote = url ? ` && git -C ${folder} remote add origin ${quote(url)}` : ''

    return `[ -d ${folder}/.git ] || { git init -q ${folder}${addRemote}; }
      git -C ${folder} fetch -q --no-write-fetch-head ${copy} ${baseRefs} +refs/altrove/start:refs/altrove/start
      git -C ${folder} switch -q --no-track -C ${quote(branch)} refs/altrove/start
      ${authorOf(repo)
        .map(([key, value]) => `git -C ${folder} config ${key} ${quote(value)}`)
        .join('\n')}`
  })

  await onStation(saved.station, ['set -e', ...steps].join('\n'))
}

/**
 * The author that the repository has here, also when it comes from an `includeIf` for its folder. Without one, Git on the
 * station refuses to commit and agents make up a name, which `altrove sign` keeps.
 */
export function authorOf({ source }: Pick<SavedRepo, 'source'>): [key: string, value: string][] {
  return ['user.name', 'user.email'].flatMap((key): [string, string][] => {
    const value = line(source, ['config', '--get', key], { ok: [0, 1] })
    return value ? [[key, value]] : []
  })
}

/** The address of the remote, without the password that it can hold. */
export function addressOf({ source }: Pick<SavedRepo, 'source'>): string {
  const remote = git(source, ['remote', 'get-url', 'origin'], { ok: [0, 2, 128] }).out.trim()
  return remote
    .replace(/^(https?:\/\/)[^/?#]*@/i, '$1')
    .replace(/^(ssh:\/\/[^/:@]*):[^/]*@/i, '$1@')
}

/**
 * The `git` of a station with a job, until the reset. T3 offers this station too when it adds a project to a machine, and
 * the real Git would fail without a reason that helps, or make a clone that nothing syncs. The first lines are the ones
 * of clone-listener.sh. In `sh`, because every exchange goes through it many times.
 */
function busyGit({ station, project }: SavedJob) {
  return `#!/bin/sh
# listener 0
if [ $# = 5 ] && [ "$1 $2 $3" = 'clone --progress --' ] && [ "$(cat /proc/$PPID/comm)" = t3 ]; then
  echo ${quote(`Altrove: ${station} is busy with ${project}. Choose a free station, or run: altrove done ${station}`)} >&2
  exit 1
fi
exec /usr/bin/git "$@"
`
}

/** Starts the installation of the dependencies, which goes on by itself. */
export async function launch(job: SavedJob): Promise<void> {
  const { station, repos } = job
  const folders = repos.map(({ folder }) => quote(folder)).join(' ')

  await onStation(
    station,
    `set -e
    git=~/.local/bin/git
    if [ ! -e $git ] || grep -qs '^# listener [0-9]*$' $git; then
      mkdir -p ~/.local/bin; printf %s ${quote(busyGit(job))} > $git.job; chmod +x $git.job; mv $git.job $git
    fi
    printf %s ${quote(PREPARE)} > /tmp/altrove-prepare
    (nohup bash /tmp/altrove-prepare ${folders} >/dev/null 2>&1 &)`
  )
}

/** Waits for the installs that `launch` started, however long they take. */
export async function waitForSetup({ station, starting }: SavedJob): Promise<void> {
  if (starting && isAlive(starting)) {
    throw new Problem('JOB_STARTING', `Job on ${station} is still starting`)
  }

  if (starting) {
    throw new Problem('JOB_INTERRUPTED', `Job on ${station} was interrupted while starting`, [
      `done ${station}`,
    ])
  }

  // The state that prepare.sh left, then its log.
  const script = `${WAIT_FOR_SETUP}; cd ~/.local/state/altrove && cat prepare && tail -n 40 prepare.log`

  const [state = '', ...log] = (
    await run('ssh', [...PRIVATE, station, script], { timeout: 0 })
  ).split('\n')
  if (state.startsWith('done')) return

  throw new Problem(
    'SETUP_FAILED',
    [`Dependency install failed on ${station}: ${state}`, ...log].join('\n')
  )
}
