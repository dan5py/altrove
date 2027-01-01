import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import type { Check } from '../doctor.ts'
import { runCli } from './run-cli.ts'

const station = {
  name: 'lab-1',
  running: true,
  image: 'station-base',
  address: 'localhost',
  t3Port: 4321,
  sshPort: 1234,
  state: 'clean',
}

const job = {
  id: 'one',
  station: 'lab-1',
  project: 'app',
  workspace: '/home/ubuntu/code/app',
  mac: tmpdir(),
  repos: [],
}

interface Setting {
  /** The variables that T3 Code has for Claude. */
  environment?: { name: string; value: string }[]
  running?: boolean
  jobs?: unknown[]
}

/** What `altrove doctor` says of a station. */
async function checksOf(t: TestContext, { environment = [], running = true, jobs = [] }: Setting) {
  const home = mkdtempSync(join(tmpdir(), 'altrove-doctor-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const settings = {
    providerInstances: { claudeAgent: { environment }, codex: { enabled: false } },
  }

  mkdirSync(join(home, '.t3/userdata'), { recursive: true })
  writeFileSync(join(home, '.t3/userdata/settings.json'), JSON.stringify(settings))
  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes: { lab: { ssh: 'gate' } } }))

  const state = join(home, '.local/state/altrove')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'jobs.json'), JSON.stringify(jobs))

  mkdirSync(join(home, '.ssh/config.d'), { recursive: true })
  writeFileSync(join(home, '.ssh/config.d/16-altrove.conf'), 'Host lab-1\n  Port 1234\n')

  // The station is this computer, with an empty home folder and nobody signed in.
  const bin = join(home, 'bin')
  mkdirSync(bin)

  for (const agent of ['claude', 'codex']) {
    writeFileSync(join(bin, agent), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  }

  writeFileSync(
    join(bin, 'ssh'),
    `#!/bin/sh
    while [ "$1" = -o ]; do shift 2; done
    case "$*" in
      'gate status') echo '${JSON.stringify({ stations: [{ ...station, running }], images: [] })}' ;;
      *) shift; exec bash -c "$(echo "$*" | sed 's/^bash -lc/bash -c/')" ;;
    esac`,
    { mode: 0o700 }
  )

  const { stdout } = await runCli(['doctor', '--json'], {
    cwd: home,
    env: {
      HOME: home,
      PATH: [bin, process.env.PATH].join(delimiter),
      ALTROVE_CONFIG: join(home, 'config.json'),
    },
  })

  const { checks } = JSON.parse(stdout) as { checks: Check[] }

  return new Map(checks.map((check) => [check.what, check]))
}

test('doctor takes a token of Claude in the settings of T3 Code for a sign-in', async (t) => {
  const token = { name: 'CLAUDE_CODE_OAUTH_TOKEN', value: '' }

  const [withToken, withoutToken] = await Promise.all([
    checksOf(t, { environment: [token] }),
    checksOf(t, { environment: [{ name: 'OTHER', value: '' }] }),
  ])

  assert.equal(withToken.get('agents')?.detail, 'claude')
  assert.equal(withoutToken.get('agents')?.detail, 'none signed in')
})

test('doctor takes a station that is off for a problem only if it has a job', async (t) => {
  const [withJob, withoutJob] = await Promise.all([
    checksOf(t, { running: false, jobs: [job] }),
    checksOf(t, { running: false }),
  ])

  assert.equal(withJob.get('status')?.ok, false)
  assert.equal(withJob.get('status')?.remedy, 'altrove start lab-1')
  assert.equal(withoutJob.get('status')?.ok, true)
})
