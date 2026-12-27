import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

const station = {
  name: 'lab-1',
  running: true,
  image: 'station-base',
  address: 'localhost',
  t3Port: 4321,
  sshPort: 1234,
  state: 'clean',
}

/** What `altrove doctor` says of a station whose T3 Code has these variables for Claude. */
function checksOf(t: TestContext, environment: { name: string; value: string }[]) {
  const home = mkdtempSync(join(tmpdir(), 'altrove-doctor-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const settings = {
    providerInstances: { claudeAgent: { environment }, codex: { enabled: false } },
  }

  mkdirSync(join(home, '.t3/userdata'), { recursive: true })
  writeFileSync(join(home, '.t3/userdata/settings.json'), JSON.stringify(settings))
  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes: { lab: { ssh: 'gate' } } }))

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
      'gate status') echo '${JSON.stringify({ stations: [station], images: [] })}' ;;
      *) shift; exec bash -c "$(echo "$*" | sed 's/^bash -lc/bash -c/')" ;;
    esac`,
    { mode: 0o700 }
  )

  const cli = resolve(import.meta.dirname, '../main.ts')

  const { stdout } = spawnSync(process.execPath, [cli, 'doctor', '--json'], {
    cwd: home,
    env: {
      HOME: home,
      PATH: [bin, process.env.PATH].join(delimiter),
      ALTROVE_CONFIG: join(home, 'config.json'),
    },
    encoding: 'utf8',
    timeout: 20_000,
  })

  const { checks } = JSON.parse(stdout) as { checks: { what: string; detail: string }[] }

  return new Map(checks.map(({ what, detail }) => [what, detail]))
}

test('doctor takes a token of Claude in the settings of T3 Code for a sign-in', (t) => {
  const token = { name: 'CLAUDE_CODE_OAUTH_TOKEN', value: '' }
  assert.equal(checksOf(t, [token]).get('agents'), 'claude')
  assert.equal(checksOf(t, [{ name: 'OTHER', value: '' }]).get('agents'), 'none signed in')
})
