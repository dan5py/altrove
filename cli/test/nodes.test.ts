import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { TestContext } from 'node:test'

import { runCli } from './run-cli.ts'

const station = {
  name: 'lab-1',
  running: true,
  image: 'station-base',
  address: '10.0.0.1',
  t3Port: 4321,
  sshPort: 1234,
  cpus: '8',
  memory: '12GiB',
  disk: '40GiB',
  state: 'used',
}

function alias(name: string, address: string, user: string, node?: string) {
  const mark = node ? `  # On node ${node}\n` : ''
  return `Host ${name}\n${mark}  HostName ${address}\n  User ${user}\n`
}

const ALIASES = [
  alias('altrove-one', '10.0.0.1', 'altrove-gate'),
  alias('lab-1', 'vpn-name', 'ubuntu', 'altrove-one'),
  alias('altrove-two', '10.0.0.2', 'altrove-gate'),
  // Behind the same address as the other node.
  alias('work-1', '10.0.0.1', 'ubuntu', 'altrove-two'),
]

interface World {
  /** What the node `one` says to `status`. Without it, the node cannot be reached. */
  answer?: object
  jobs?: unknown[]
  otherAlias?: string
}

async function run(
  t: TestContext,
  args: string[],
  { answer, jobs = [], otherAlias = '' }: World = {}
) {
  const home = mkdtempSync(join(tmpdir(), 'altrove-nodes-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const write = (file: string, text: string, mode = 0o600) => {
    mkdirSync(join(home, file, '..'), { recursive: true })
    writeFileSync(join(home, file), text, { mode })
  }

  const nodes = { one: { ssh: 'altrove-one' }, two: { ssh: 'altrove-two' } }
  write('config.json', JSON.stringify({ nodes, mine: 'kept' }))
  write('.local/state/altrove/jobs.json', JSON.stringify(jobs))
  write('.ssh/config.d/16-altrove.conf', ALIASES.join('') + otherAlias)
  write('.ssh/known_hosts_altrove', 'station-lab-1 a\nstation-work-1 b\n')

  write(
    'ssh',
    `#!/bin/sh
    case "$*" in
      'altrove-one status') ${answer ? `echo '${JSON.stringify(answer)}'` : 'exit 255'} ;;
      'altrove-two status') echo '{"stations":[],"images":[]}' ;;
      'altrove-one resize lab-1 12 - 8') echo '${JSON.stringify({ ...station, hostKey: 'a' })}' ;;
      *) echo "unexpected: $*" >&2; exit 99 ;;
    esac`,
    0o700
  )

  const { status, stdout } = await runCli([...args, '--json'], {
    cwd: home,
    env: { HOME: home, PATH: home, ALTROVE_CONFIG: join(home, 'config.json') },
  })

  const read = (file: string) => readFileSync(join(home, file), 'utf8')

  return {
    status,
    answer: JSON.parse(stdout),
    config: JSON.parse(read('config.json')),
    aliases: read('.ssh/config.d/16-altrove.conf'),
    knownHosts: read('.ssh/known_hosts_altrove'),
  }
}

const empty = { stations: [], images: [] }
const busy = { stations: [station], images: [] }
const REMOVE = ['node', 'remove', 'one']
const both = { one: { ssh: 'altrove-one' }, two: { ssh: 'altrove-two' } }

describe('nodes', { concurrency: true }, () => {
  test('a node without stations is forgotten, and nothing else is', async (t) => {
    const { status, config, aliases } = await run(t, REMOVE, { answer: empty })

    assert.equal(status, 0)
    assert.deepEqual(config, { nodes: { two: both.two }, mine: 'kept' })
    assert.equal(aliases.trim(), ALIASES.slice(2).join('').trim())
  })

  test('a node with stations stays', async (t) => {
    const { answer, config, aliases } = await run(t, REMOVE, { answer: busy })

    assert.equal(answer.code, 'HAS_STATIONS')
    assert.deepEqual(config.nodes, both)
    assert.equal(aliases, ALIASES.join(''))
  })

  test('a node that does not answer is forgotten only with a confirmation', async (t) => {
    const [asked, confirmed] = await Promise.all([
      run(t, REMOVE),
      run(t, [...REMOVE, '--confirm', 'one']),
    ])

    assert.equal(asked.answer.code, 'NOT_CONFIRMED')
    assert.match(asked.answer.message, /lab-1/)
    assert.deepEqual(asked.config.nodes, both)

    assert.deepEqual(confirmed.answer.forgotten, ['lab-1'])
    assert.deepEqual(confirmed.config.nodes, { two: both.two })
    assert.equal(confirmed.aliases.trim(), ALIASES.slice(2).join('').trim())
    assert.equal(confirmed.knownHosts, 'station-work-1 b\n')
  })

  test('a node that does not answer stays while one of its stations has a job', async (t) => {
    const job = { id: 'a', station: 'lab-1', project: 'app', workspace: '/app', mac: '/app.lab-1' }

    const { answer, config } = await run(t, [...REMOVE, '--confirm', 'one'], {
      jobs: [{ ...job, repos: [] }],
    })

    assert.equal(answer.code, 'HAS_JOB')
    assert.deepEqual(config.nodes, both)
  })

  test('an alias without the name of its node is left alone, but its job counts', async (t) => {
    const otherAlias = alias('old-1', '10.0.0.1', 'ubuntu')
    const job = { id: 'a', station: 'old-1', project: 'app', workspace: '/app', mac: '/app.old-1' }
    const jobs = [{ ...job, repos: [] }]

    const [withoutJob, withJob] = await Promise.all([
      run(t, REMOVE, { answer: empty, otherAlias }),
      run(t, REMOVE, { answer: empty, otherAlias, jobs }),
    ])

    assert.match(withoutJob.aliases, /^Host old-1$/m)
    assert.equal(withJob.answer.code, 'HAS_JOB')
  })

  test('create does not take the name of a station on a node that is off', async (t) => {
    const { answer, aliases } = await run(t, ['create', 'lab-1', '--on', 'two', '--no-link'])

    assert.equal(answer.code, 'STATION_LOST')
    assert.equal(aliases, ALIASES.join(''))
  })

  test('resize sends only what changes', async (t) => {
    const args = ['resize', 'lab-1', '--memory', '12', '--cpus', '8']
    const { status, answer } = await run(t, args, { answer: busy })

    assert.equal(status, 0)
    assert.deepEqual(answer, { station: 'lab-1', cpus: '8', memory: '12GiB', disk: '40GiB' })
  })

  test('resize without a limit says what it needs', async (t) => {
    const { answer } = await run(t, ['resize', 'lab-1'], { answer: busy })

    assert.equal(answer.code, 'NOTHING_TO_CHANGE')
  })

  test('list says which repositories no longer sync, and the station stays busy', async (t) => {
    const repo = (name: string, conflict?: string) => ({
      name,
      mac: `/app.lab-1/${name}`,
      folder: `/app/${name}`,
      source: `/${name}`,
      baseRef: 'refs/heads/main',
      conflict,
    })

    const job = { id: 'a', station: 'lab-1', project: 'app', workspace: '/app', mac: '/app.lab-1' }

    const conflictsWith = async (conflict?: string) => {
      const jobs = [{ ...job, repos: [repo('api'), repo('web', conflict)] }]
      const [line] = (await run(t, ['list'], { answer: busy, jobs })).answer.stations
      assert.equal(line.state, 'busy')

      return line.conflicts
    }

    const [withConflict, withoutConflict] = await Promise.all([
      conflictsWith('abc123'),
      conflictsWith(),
    ])

    assert.deepEqual(withConflict, ['/app.lab-1/web'])
    assert.equal(withoutConflict, undefined)
  })
})
