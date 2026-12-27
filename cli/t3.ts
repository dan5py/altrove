import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

import { git } from '../handoff/src/git.ts'
import { quote } from '../handoff/src/station.ts'
import type { SavedJob } from './jobs.ts'
import { readJson } from './json-file.ts'
import { Problem } from './problem.ts'
import { onStation } from './run.ts'

const DATABASE = join(homedir(), '.t3/userdata/statev2.sqlite')
const RUNTIME = join(homedir(), '.t3/userdata/server-runtime.json')

/**
 * What a job needs on its station. Before it, `t3 project add` does not bring back an archived project, and
 * `t3 thread list` leaves out the background tasks, so a station at work can look idle.
 */
export const OLDEST_T3 = '0.1.10'

/** The version of T3 Code on this computer: the one that runs, or that ran last. */
export function versionOfT3(): string | undefined {
  try {
    return readJson(RUNTIME, z.object({ serverVersion: z.string() }), { serverVersion: '' })
      .serverVersion
  } catch {
    return undefined
  }
}

/**
 * The name of a project in T3 Code on this computer. No command of T3 gives it, so it comes from its database. The name
 * of the folder, which T3 starts from, is good enough if the project is not there or the database has changed shape.
 */
export function titleInT3(folder: string): string {
  try {
    using database = new DatabaseSync(DATABASE, { readOnly: true, timeout: 2_000 })

    const project = database
      .prepare(
        'select title from projection_projects where workspace_root = ? and deleted_at is null'
      )
      .get(folder)

    return typeof project?.title === 'string' ? project.title : basename(folder)
  } catch {
    return basename(folder)
  }
}

/** The project in T3 Code on this computer that comes from a remote. With several copies, the one that was added or changed last. */
export function folderInT3(remote: string): string {
  const wanted = addressOf(remote)

  const found = foldersInT3()
    .map((folder) => ({ folder, ...addressOf(originOf(folder)) }))
    .filter(({ path }) => path && path === wanted.path)

  // T3 can clone over another protocol, which some servers answer on another port or under another name.
  const sameHost = found.filter(({ host }) => host === wanted.host)
  const sameServer = sameHost.filter(({ port }) => port === wanted.port)
  const [project, ...others] = [sameServer, sameHost, found].find(({ length }) => length) ?? []
  if (!project) {
    throw new Problem('NO_PROJECT', `No local T3 Code project for ${remote}`)
  }

  if (others.some(({ host, port }) => host !== project.host || port !== project.port)) {
    throw new Problem('SEVERAL_PROJECTS', `Several local T3 Code projects for ${remote}`)
  }

  return project.folder
}

/** The projects in T3 Code on this computer, the last used first. */
export function foldersInT3(): string[] {
  using database = new DatabaseSync(DATABASE, { readOnly: true, timeout: 2_000 })

  return database
    .prepare(
      `select workspace_root from projection_projects
      where deleted_at is null and archived_at is null order by updated_at desc`
    )
    .all()
    .map(({ workspace_root: folder }) => String(folder))
}

/** Where a job gets its code from. */
function originOf(folder: string) {
  return git(folder, ['config', '--local', '--get', 'remote.origin.url'], {
    ok: [0, 1, 128],
  }).out.trim()
}

/** The path is `owner/name`. The port is empty if the address does not say it. */
function addressOf(url: string): { host: string; port: string; path: string } {
  const [, host = '', port = '', path = ''] =
    /^(?:[a-z+]+:\/\/)?(?:[^/@]*@)?([^/:]+)(?::(\d+)(?=\/))?[/:]+(.+)$/i.exec(url) ?? []

  const name = path.replace(/\/+$|\.git\/?$/g, '').toLowerCase()

  return { host: host.toLowerCase(), port, path: name }
}

/** Defines `api` in a script: what the commands of T3 ask its server, for the things that no command does. */
const API = `
  token=$(t3 auth session issue --ttl 5m --label stations --scope orchestration:read --scope orchestration:operate --token-only)
  api() { curl -fsS -m 10 -H @- -H 'Content-Type: application/json' "http://127.0.0.1:3774/api/projects$1" "\${@:2}" <<<"Authorization: Bearer $token"; }`

/**
 * Shows the project of a job in T3, as one with the project here. Goes on by itself.
 *
 * T3 keeps the name they have here only if both have it and one was renamed: otherwise it shows the station's name, or
 * the one of the remote repository. It joins them by that repository, but for a minute or two it remembers that the
 * folder was missing, and it looks again only when somebody reads the list. So the list is read until it knows.
 */
export async function showInT3({ station, workspace }: SavedJob, title: string): Promise<void> {
  const project = quote(workspace)

  const script = `
    t3 project add ${project}
    t3 project rename ${project} ${quote(title)}
    git -C ${project} remote get-url origin || exit
    ${API}
    for _ in $(seq 40); do
      api '' | jq -e --arg folder ${project} 'any(.projects[]; .workspaceRoot == $folder and .repositoryIdentity)' && exit
      sleep 5
    done`

  await onStation(station, `(nohup bash -c ${quote(script)} >/dev/null 2>&1 &)`)
}

/**
 * Restarts T3 if a clone has failed in a folder of the job. Retrying it would delete the folder with the job in it, and T3
 * remembers the clone until it stops. What a failed clone leaves is a folder without a commit.
 */
export function forgetClones({ station, repos }: SavedJob) {
  const folders = repos.map(({ folder }) => quote(folder)).join(' ')

  return onStation(
    station,
    `failed=
    for folder in ${folders}; do
      [ ! -d "$folder" ] || git -C "$folder" rev-parse -q --verify HEAD >/dev/null 2>&1 || failed=1
    done
    [ "$failed" ] || exit 0
    systemctl --user restart t3code.service || exit
    for _ in $(seq 100); do
      ! curl -fs -m 1 http://127.0.0.1:3774/.well-known/t3/environment >/dev/null || exit 0
      sleep 0.2
    done
    echo 'T3 Code does not answer after a restart' >&2; exit 1`
  )
}

/** Puts the threads of a job among the settled ones. A new message brings one back. */
export function settleThreads({ station, workspace }: SavedJob) {
  return onStation(
    station,
    `set -o pipefail
    t3 thread list --project ${quote(workspace)} --json | jq -r '.[] | select(.settled | not) | .threadId' | xargs -r -n 1 -P 4 t3 thread settle >/dev/null`
  )
}

/**
 * Takes the project of a job out of T3's pickers, with its conversations kept. The folder is about to go, and without it
 * T3 no longer sees that this is the project that is also here, so it would show it twice. The next job restores it,
 * because `t3 project add` does.
 */
export function archiveInT3({ station, workspace }: SavedJob) {
  return onStation(
    station,
    `set -eo pipefail
    ${API}
    api '' | jq -c --arg folder ${quote(workspace)} --arg id "$(cat /proc/sys/kernel/random/uuid)" '.projects[]
      | select(.workspaceRoot == $folder and .deletedAt == null)
      | {type: "project.update", commandId: $id, projectId: .id, archived: true}' > /tmp/altrove-archive
    [ ! -s /tmp/altrove-archive ] || api /mutate -d @/tmp/altrove-archive >/dev/null`
  )
}

export function restoreInT3({ station, workspace }: SavedJob) {
  return onStation(station, `t3 project add ${quote(workspace)}`)
}
