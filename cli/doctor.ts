import { existsSync } from 'node:fs'
import { z } from 'zod'

import { knownNodes } from './config.ts'
import { active, isAlive, load } from './jobs.ts'
import { HOW_TO_UPDATE, newVersion } from './new-version.ts'
import { hasAlias, statusOf } from './node.ts'
import type { NodeStatus, StationInfo } from './node.ts'
import { ageOfNode } from './revision.ts'
import { onStation } from './run.ts'
import { isServiceBehind, serviceRunning } from './service.ts'
import { OLDEST_T3, versionOfT3 } from './t3.ts'
import { checkGit, isAtLeast, isOlder, VERSION } from './versions.ts'

export const Check = z.object({
  ok: z.boolean(),
  where: z.string().describe('This computer, a node, a station of a node, or the jobs'),
  what: z.string(),
  detail: z.string(),
  remedy: z
    .string()
    .optional()
    .describe('How to fix the problem. If `ok` is true, an update that can wait'),
})

export type Check = z.output<typeof Check>

type Finding = Omit<Check, 'where'>

const AGENTS = ['claude', 'codex', 'antigravity']

/** After the name of an agent. The terminal looks for it, to color that agent. */
export const SIGNED_OUT = '(not signed in)'

/** Per cent. With no room left, all the stations of a node stop working. */
const FULL = 90

/** Says what is wrong and what to do about it. Changes nothing. */
export async function doctor(): Promise<Check[]> {
  const checks = await Promise.all([
    checkComputer(),
    ...Object.entries(knownNodes()).map(([name, { ssh }]) => checkNode(name, ssh)),
  ])

  return [...checks.flat(), ...at('Jobs', checkJobs())]
}

function at(where: string, findings: Finding[]): Check[] {
  return findings.map((finding) => ({ where, ...finding }))
}

const good = (what: string, detail: string): Finding => ({ ok: true, what, detail })

function canWait(what: string, detail: string, remedy: string): Finding {
  return {
    ok: true,
    what,
    detail,
    remedy,
  }
}

function bad(what: string, detail: string, remedy: string): Finding {
  return {
    ok: false,
    what,
    detail,
    remedy,
  }
}

async function checkComputer(): Promise<Check[]> {
  const { node } = process.versions
  const git = await checkGit()

  // The first step for a new user.
  const first = bad('nodes', 'none yet', 'altrove node add <name> <host>')
  const isNew = !Object.keys(knownNodes()).length

  return at('This computer', [
    checkVersion(),
    isAtLeast(node, 24, 0)
      ? good('Node.js', node)
      : bad('Node.js', node, 'upgrade to Node 24 or newer'),
    git.remedy ? bad('Git', git.version, git.remedy) : good('Git', git.version),
    await checkService(),
    ...(isNew ? [first] : []),
  ])
}

function checkVersion(): Finding {
  const newer = newVersion()
  if (!newer) return good('Altrove', VERSION)

  return canWait('Altrove', `${VERSION}, older than the latest (${newer})`, HOW_TO_UPDATE)
}

async function checkService(): Promise<Finding> {
  const what = 'background sync'
  if (!(await serviceRunning())) return bad(what, 'not running', 'altrove service install')

  return (await isServiceBehind()) ? bad(what, 'outdated', 'altrove update') : good(what, 'running')
}

async function checkNode(name: string, ssh: string): Promise<Check[]> {
  const where = `Node ${name}`

  let status: NodeStatus
  try {
    status = await statusOf(ssh)
  } catch (error) {
    return at(where, [unreachable('machine', error)])
  }

  const stations = await Promise.all(
    status.stations.map(async (station) =>
      at(`${where} / ${station.name}`, await checkStation(station, name))
    )
  )

  const itself = at(where, [
    checkScripts(status),
    ...checkMachine(status),
    ...status.recipes.map(checkImage),
  ])

  return [...itself, ...stations.flat()]
}

function checkScripts(status: NodeStatus): Finding {
  const { state, versions } = ageOfNode(status)
  if (state === 'current') return good('scripts', 'up to date')
  if (state === 'newer') {
    return bad('scripts', `newer (${versions})`, 'update Altrove on this computer')
  }

  return bad('scripts', versions ? `outdated (${versions})` : 'outdated', 'altrove update')
}

function unreachable(what: string, error: unknown) {
  return bad(what, 'unreachable', `check that it is on. ${(error as Error).message}`)
}

function checkMachine(status: NodeStatus): Finding[] {
  const { isolated, needsRestart, diskUsed, baseImage } = status

  const open = bad(
    'network',
    'stations not isolated',
    'on the node: sudo nft -f /etc/altrove/altrove.nft'
  )

  const old = bad(
    'machine',
    'restart needed for an update',
    'on the node, with its stations free: sudo reboot'
  )

  const full = bad('station disk', `${diskUsed}% full`, 'free space in the stations, or remove one')

  const stale = bad(
    'station-base',
    'last build failed, stations use the previous image',
    'wait for the next try, at night. Log on the node: journalctl -u altrove-image'
  )

  return [
    ...(isolated ? [] : [open]),
    ...(needsRestart ? [old] : []),
    ...(diskUsed >= FULL ? [full] : []),
    ...(baseImage === 'failed' ? [stale] : []),
  ]
}

function checkImage({ image, state }: NodeStatus['recipes'][number]): Finding {
  if (state !== 'failed') return good(image, state)

  return bad(
    image,
    'last build failed, jobs use the previous image if there is one',
    `wait for the next try, at night. Log on the node: journalctl -u altrove-project@${image}, or -u altrove-image for a build at night`
  )
}

async function checkStation(
  { name, state, running }: StationInfo,
  node: string
): Promise<Finding[]> {
  if (state === 'cleaning') return [good('status', 'resetting')]

  const failed =
    state === 'failed'
      ? [
          bad(
            'status',
            'last reset failed',
            `start a job on it to try again. Log on node ${node}: journalctl -u altrove-later-${name}`
          ),
        ]
      : []
  if (!running) return failed.length ? failed : [checkStopped(name)]
  if (!hasAlias(name)) {
    return [...failed, canWait('status', 'not linked to this computer', `altrove link ${name}`)]
  }

  try {
    return [...failed, ...(await checkInside(name))]
  } catch (error) {
    return [...failed, unreachable('status', error)]
  }
}

function checkStopped(name: string): Finding {
  const hasJob = load().some((job) => job.station === name && active(job))

  return hasJob
    ? bad('status', 'off during a job, so nothing syncs', `altrove start ${name}`)
    : good('status', 'off')
}

/**
 * T3 Code writes in its settings only what the user changed: Claude and Codex start on, Antigravity starts off. A token
 * among the variables of Claude there is a sign-in that `claude` in a shell does not know.
 */
async function checkInside(name: string): Promise<Finding[]> {
  const found = await onStation(
    name,
    `
    curl -fsS -m 3 http://127.0.0.1:3774/.well-known/t3/environment 2>/dev/null | jq -r '"t3: \\(.serverVersion // empty)"'
    claude auth status >/dev/null 2>&1 && echo "signed in: claude"
    jq -e 'any(.providerInstances.claudeAgent.environment[]?; .name == "CLAUDE_CODE_OAUTH_TOKEN")' ~/.t3/userdata/settings.json >/dev/null 2>&1 && echo "signed in: claude"
    codex login status >/dev/null 2>&1 && echo "signed in: codex"
    compgen -G "$HOME/.t3/userdata/providers/antigravity/*/antigravity-acp/cache/acp-auth-state.json" >/dev/null && echo "signed in: antigravity"
    (cat ~/.t3/userdata/settings.json 2>/dev/null || echo '{}') | jq -r '.providerInstances
      | (select(.claudeAgent.enabled != false) | "enabled: claude"),
        (select(.codex.enabled != false) | "enabled: codex"),
        (select(.antigravity.enabled == true) | "enabled: antigravity")'
    cat ~/.local/state/altrove/prepare 2>/dev/null; true`
  )

  const lines = found.split('\n')

  const after = (start: string) =>
    lines.filter((line) => line.startsWith(start)).map((line) => line.slice(start.length))

  const [failure] = after('failed ')
  const [t3] = after('t3: ')

  return [
    checkT3(name, t3),
    checkAgents(name, after('signed in: '), after('enabled: ')),
    ...(failure === undefined
      ? []
      : [bad('dependencies', 'install failed', `see the log: altrove wait ${name}`)]),
  ]
}

function checkAgents(name: string, signedIn: string[], enabled: string[]): Finding {
  const remedy = `T3 Code > Settings > Providers, then choose ${name}`
  if (!signedIn.length) return bad('agents', 'none signed in', remedy)

  const agents = AGENTS.filter((agent) => signedIn.includes(agent) || enabled.includes(agent))

  const detail = agents
    .map((agent) => (signedIn.includes(agent) ? agent : `${agent} ${SIGNED_OUT}`))
    .join(', ')

  return agents.every((agent) => signedIn.includes(agent))
    ? good('agents', detail)
    : canWait('agents', detail, `${remedy} and sign in, or turn off the agents you do not use`)
}

/** Compared with this computer, because T3 Code wants both sides to match. A nightly has several newer ones a day. */
function checkT3(name: string, version: string | undefined): Finding {
  const what = 'T3 Code'
  if (!version) {
    return bad(what, 'does not answer', `ssh ${name} systemctl --user status t3code.service`)
  }

  const remedy = `T3 Code > Settings > Environments > ${name} > Update server`
  if (isOlder(version, OLDEST_T3)) {
    return bad(what, `${version}, too old: jobs need ${OLDEST_T3}`, remedy)
  }

  const here = versionOfT3()
  if (here && isOlder(version, here)) {
    return canWait(what, `${version}, older than here (${here})`, remedy)
  }

  if (here && isOlder(here, version)) {
    return canWait(what, `${version}, newer than here (${here})`, 'update T3 Code on this computer')
  }

  return good(what, version)
}

function checkJobs(): Finding[] {
  return load()
    .filter(({ mac, starting }) => !existsSync(mac) && !(starting && isAlive(starting)))
    .map(({ mac, station }) =>
      bad(station, `local folder missing: ${mac}`, `altrove done ${station}`)
    )
}
