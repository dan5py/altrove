import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

const free = {
  name: 'lab-2',
  running: true,
  image: 'app',
  address: 'localhost',
  t3Port: 4321,
  sshPort: 1234,
  state: 'clean',
}

const job = {
  id: 'one',
  station: 'lab-2',
  project: 'app',
  workspace: '/home/ubuntu/code/app',
  mac: '/nowhere/app.lab-2',
  repos: [],
}

const ALIASES = 'Host lab-1\n  Port 1\nHost lab-2\n  Port 2\nHost lab-20\n  Port 3\n'
const KNOWN_HOSTS = 'station-lab-1 a\nstation-lab-2 b\nstation-lab-20 c\n'

/** Runs `altrove remove lab-2` against a node that writes down the order to remove it. */
function remove(t: TestContext, args: string[], station = free, jobs: unknown[] = []) {
  const home = mkdtempSync(join(tmpdir(), 'altrove-remove-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const write = (file: string, text: string, mode = 0o600) => {
    mkdirSync(join(home, file, '..'), { recursive: true })
    writeFileSync(join(home, file), text, { mode })
  }

  write('config.json', JSON.stringify({ nodes: { lab: { ssh: 'node-test' } } }))
  write('.local/state/altrove/jobs.json', JSON.stringify(jobs))
  write('.ssh/config.d/16-altrove.conf', ALIASES)
  write('.ssh/known_hosts_altrove', KNOWN_HOSTS)

  write(
    'ssh',
    `#!/bin/sh
    case "$1 $2" in
      'node-test status') echo '${JSON.stringify({ stations: [station], images: ['app'] })}' ;;
      'node-test remove lab-2') echo removed > "$HOME/removed"; echo null ;;
      *) exit 99 ;;
    esac`,
    0o700
  )

  const cli = resolve(import.meta.dirname, '../main.ts')

  const { status, stdout } = spawnSync(process.execPath, [cli, 'remove', ...args, '--json'], {
    cwd: home,
    env: { HOME: home, PATH: home, ALTROVE_CONFIG: join(home, 'config.json') },
    encoding: 'utf8',
    timeout: 10_000,
  })

  return {
    status,
    stdout,
    isRemoved: existsSync(join(home, 'removed')),
    aliases: readFileSync(join(home, '.ssh/config.d/16-altrove.conf'), 'utf8'),
    knownHosts: readFileSync(join(home, '.ssh/known_hosts_altrove'), 'utf8'),
  }
}

const confirmed = ['lab-2', '--confirm', 'lab-2']

test('remove takes away the station and only its own SSH alias', (t) => {
  const { status, stdout, isRemoved, aliases, knownHosts } = remove(t, confirmed)

  assert.equal(status, 0, stdout)
  assert.ok(isRemoved)
  assert.equal(aliases, 'Host lab-1\n  Port 1\nHost lab-20\n  Port 3\n')
  assert.equal(knownHosts, 'station-lab-1 a\nstation-lab-20 c\n')
})

const refusals = [
  { why: 'without a confirmation', code: 'NOT_CONFIRMED', args: ['lab-2'] },
  { why: 'with another name', code: 'NOT_CONFIRMED', args: ['lab-2', '--confirm', 'lab-1'] },
  { why: 'during a job', code: 'HAS_JOB', args: confirmed, jobs: [job] },
  {
    why: 'while it is off',
    code: 'STOPPED',
    args: confirmed,
    station: { ...free, running: false },
  },
]

for (const { why, code, args, station, jobs } of refusals) {
  test(`remove does nothing ${why}`, (t) => {
    const { status, stdout, isRemoved, aliases } = remove(t, args, station, jobs)

    assert.equal(status, 1)
    assert.match(stdout, new RegExp(code))
    assert.equal(isRemoved, false)
    assert.equal(aliases, ALIASES)
  })
}
