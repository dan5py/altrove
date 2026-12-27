import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, test } from 'node:test'
import type { TestContext } from 'node:test'

import { runCli } from './run-cli.ts'

const station = {
  running: true,
  image: 'station-base',
  address: '10.0.0.1',
  t3Port: 4321,
  sshPort: 1234,
}

type State = 'clean' | 'used' | 'held'

/** Asks for a job from a node that refuses to empty any station. Gives what it was asked, and the answer to the user. */
async function refusedJob(t: TestContext, stations: Record<string, State>, args: string[] = []) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'altrove-start-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const app = join(home, 'app')
  const git = (...words: string[]) => execFileSync('git', ['-C', app, ...words])
  mkdirSync(app)
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')

  const status = {
    stations: Object.entries(stations).map(([name, state]) => ({
      ...station,
      name,
      state: state === 'held' ? 'used' : state,
      held: state === 'held',
    })),
    images: ['station-base'],
    version: '0.1.0',
  }

  mkdirSync(join(home, 'bin'))

  writeFileSync(
    join(home, 'bin/ssh'),
    `#!/bin/sh
    while [ "$1" = -o ]; do shift 2; done
    case "$*" in
      'gate status') echo '${JSON.stringify(status)}' ;;
      'gate create '*) echo '${JSON.stringify({ ...station, state: 'clean', hostKey: 'ssh-ed25519 A' })}' | sed "s/{/{\\"name\\":\\"$(echo "$2" | cut -d' ' -f2)\\",/" ;;
      'gate reset '*) echo "$2" >> '${home}/orders'; echo "$2" | cut -d' ' -f2 >> '${home}/asked'; echo '{"error":"Unsaved work"}'; exit 1 ;;
      *) exit 99 ;;
    esac`,
    { mode: 0o700 }
  )

  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes: { one: { ssh: 'gate' } } }))

  const { stdout } = await runCli(['job', 'feat/one', ...args, '--json'], {
    cwd: app,
    env: {
      HOME: home,
      PATH: [join(home, 'bin'), process.env.PATH].join(delimiter),
      ALTROVE_CONFIG: join(home, 'config.json'),
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
    timeout: 20_000,
  })

  const read = (file: string) =>
    existsSync(join(home, file)) ? readFileSync(join(home, file), 'utf8').trim() : ''

  const jobs = read('.local/state/altrove/jobs.json') || '[]'
  assert.deepEqual(JSON.parse(jobs), [], 'nothing is left of a job that did not start')

  const aliases = [...read('.ssh/config.d/16-altrove.conf').matchAll(/^Host (.+)$/gm)]

  return {
    linked: aliases.map(([, name]) => name),
    asked: read('asked').split('\n').filter(Boolean),
    order: read('orders'),
    answer: JSON.parse(stdout),
  }
}

describe('start-job', { concurrency: true }, () => {
  test('a job takes the next station if somebody works on the first one without a job', async (t) => {
    const { asked, answer } = await refusedJob(t, { 'lab-1': 'clean', 'lab-2': 'clean' })
    assert.deepEqual(asked, ['lab-1', 'lab-2'])
    assert.equal(answer.code, 'ORDER_REFUSED')
  })

  test('a job that names a station does not take another one', async (t) => {
    const { asked } = await refusedJob(t, { 'lab-1': 'clean', 'lab-2': 'clean' }, ['--on', 'lab-2'])
    assert.deepEqual(asked, ['lab-2'])
  })

  test('a station that is not empty is taken only by name', async (t) => {
    const [unnamed, named] = await Promise.all([
      refusedJob(t, { 'lab-1': 'used' }),
      refusedJob(t, { 'lab-1': 'used' }, ['--on', 'lab-1']),
    ])

    assert.deepEqual(unnamed.asked, [])
    assert.equal(unnamed.answer.code, 'NO_FREE_STATION')
    assert.deepEqual(named.asked, ['lab-1'])
  })

  test('a station on hold is not taken, not even by name', async (t) => {
    const [unnamed, named] = await Promise.all([
      refusedJob(t, { 'lab-1': 'held' }),
      refusedJob(t, { 'lab-1': 'held' }, ['--on', 'lab-1']),
    ])

    assert.deepEqual(unnamed.asked, [])
    assert.equal(unnamed.answer.code, 'NO_FREE_STATION')
    assert.doesNotMatch(unnamed.answer.message, /--on/)
    assert.deepEqual(named.asked, [])
    assert.equal(named.answer.code, 'STATION_HELD')
  })

  test('a job on a station of another computer links it to this one', async (t) => {
    const { linked } = await refusedJob(t, { 'lab-1': 'clean', 'lab-2': 'clean' }, [
      '--on',
      'lab-2',
    ])
    assert.deepEqual(linked, ['lab-2'])
  })

  test('the node gives a free station to one computer, and a station in use only by name', async (t) => {
    const [free, named] = await Promise.all([
      refusedJob(t, { 'lab-1': 'clean' }),
      refusedJob(t, { 'lab-1': 'used' }, ['--on', 'lab-1']),
    ])

    assert.match(free.order, / free$/)
    assert.doesNotMatch(named.order, /free/)
  })
})
