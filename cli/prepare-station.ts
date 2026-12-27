import { existsSync, readFileSync } from 'node:fs'
import { execa } from 'execa'

import { PRIVATE } from '../handoff/src/ssh.ts'
import { quote } from '../handoff/src/station.ts'
import { RULES } from './config.ts'
import { Problem } from './problem.ts'
import type { PinnedSetup } from './project.ts'
import { onStation, run } from './run.ts'

/** Where the files of the project that says what the stations need are, on a station. */
const PROJECT = '/opt/station/project'

/**
 * Gives a station what the user and the project want there: rules for the agents, sign-ins to private registries and
 * what `job.sh` does. To do at every job, after the reset, which takes away all but the rules.
 */
export async function prepareStation(
  station: string,
  setup: PinnedSetup | undefined,
  npmrc: string
): Promise<void> {
  await Promise.all([
    rulesFor(setup).then((rules) => feed(station, rules, WRITE_RULES)),
    npmrc && feed(station, npmrc, WRITE_NPMRC),
  ])

  // After the sign-ins, which it can need.
  if (setup?.image) await runJobScript(station, setup, setup.image.recipe)
}

async function rulesFor(setup: PinnedSetup | undefined): Promise<string> {
  const own = existsSync(RULES) ? readFileSync(RULES, 'utf8') : ''

  const ofProject = setup?.rules
    ? await run('git', ['-C', setup.folder, 'show', `${setup.commit}:${setup.rules}`])
    : ''

  return [own, ofProject]
    .map((text) => text.trim())
    .filter(Boolean)
    .join('\n\n')
}

/** Replaces the part of a file between two marks with the input. The rest is of the user or of the agent. */
function replacePart(start: string, end: string) {
  return `
  write_part() {
    local rest; rest=$(sed '/^${start}$/,/^${end}$/d' "$1" 2>/dev/null) || true
    [ -n "$rest$part" ] || { rm -f "$1"; return; }
    mkdir -p "$(dirname "$1")"
    { [ -z "$rest" ] || printf '%s\\n\\n' "$rest"
      [ -z "$part" ] || printf '%s\\n' '${start}' "$part" '${end}'; } > "$1.new" && mv "$1.new" "$1"
  }
  set -eo pipefail; umask 077; part=$(cat)`
}

const WRITE_RULES = `${replacePart('<!-- altrove: start -->', '<!-- altrove: end -->')}
  for file in ~/.claude/CLAUDE.md ~/.codex/AGENTS.md ~/.gemini/GEMINI.md; do write_part "$file"; done`

// Not in the kept part: another project must not find the sign-ins of this one.
const WRITE_NPMRC = `${replacePart('# altrove: start', '# altrove: end')}
  write_part ~/.npmrc`

async function runJobScript(
  station: string,
  { folder, commit }: PinnedSetup,
  recipe: string
): Promise<void> {
  const script = `${recipe}/job.sh`
  const has = await run('git', ['-C', folder, 'ls-tree', '--name-only', commit, '--', script])
  if (!has) return

  const there = await onStation(station, `cat /opt/station/commit 2>/dev/null; true`)
  if (there !== commit) await sendProject(station, folder, commit)

  await onStation(station, `cd ${PROJECT} && bash ${quote(script)}`).catch((error: Error) => {
    throw new Problem('JOB_SCRIPT_FAILED', `${script} failed on ${station}\n${error.message}`)
  })
}

async function sendProject(station: string, folder: string, commit: string): Promise<void> {
  const { stdout } = await execa('git', ['-C', folder, 'archive', commit], { encoding: 'buffer' })
  await feed(
    station,
    stdout,
    `set -e
    new=$(mktemp -d); chmod 755 "$new"; tar -xf - -C "$new"
    sudo rm -rf ${PROJECT}; sudo mv "$new" ${PROJECT}
    echo ${commit} | sudo tee /opt/station/commit >/dev/null`
  )
}

/** The input can be a secret, so it goes neither in the command nor in the error. */
async function feed(station: string, input: string | Uint8Array, script: string): Promise<void> {
  const fed = await execa('ssh', [...PRIVATE, station, `bash -c ${quote(script)}`], {
    input,
    reject: false,
    timeout: 180_000,
  })
  if (fed.failed) {
    throw new Problem('STATION_SETUP_FAILED', `Cannot prepare ${station}\n${fed.stderr}`)
  }
}
