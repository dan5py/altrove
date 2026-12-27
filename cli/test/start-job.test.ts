import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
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
import { delimiter, join, resolve } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

const station = {
  running: true,
  image: 'station-base',
  address: '10.0.0.1',
  t3Port: 4321,
  sshPort: 1234,
}

type State = 'clean' | 'used' | 'held'

/** Asks for a job from a node that refuses to empty any station. Gives what it was asked, and the answer to the user. */
function refusedJob(t: TestContext, stations: Record<string, State>, args: string[] = []) {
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

  const { stdout } = spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, '../main.ts'), 'job', 'feat/one', ...args, '--json'],
    {
      cwd: app,
      env: {
        HOME: home,
        PATH: [join(home, 'bin'), process.env.PATH].join(delimiter),
        ALTROVE_CONFIG: join(home, 'config.json'),
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
      encoding: 'utf8',
      timeout: 20_000,
    }
  )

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

test('a job takes the next station if somebody works on the first one without a job', (t) => {
  const { asked, answer } = refusedJob(t, { 'lab-1': 'clean', 'lab-2': 'clean' })
  assert.deepEqual(asked, ['lab-1', 'lab-2'])
  assert.equal(answer.code, 'ORDER_REFUSED')
})

test('a job that names a station does not take another one', (t) => {
  const { asked } = refusedJob(t, { 'lab-1': 'clean', 'lab-2': 'clean' }, ['--on', 'lab-2'])
  assert.deepEqual(asked, ['lab-2'])
})

test('a station that is not empty is taken only by name', (t) => {
  const { asked, answer } = refusedJob(t, { 'lab-1': 'used' })
  assert.deepEqual(asked, [])
  assert.equal(answer.code, 'NO_FREE_STATION')

  const named = refusedJob(t, { 'lab-1': 'used' }, ['--on', 'lab-1'])
  assert.deepEqual(named.asked, ['lab-1'])
})

test('a station on hold is not taken, not even by name', (t) => {
  const { asked, answer } = refusedJob(t, { 'lab-1': 'held' })
  assert.deepEqual(asked, [])
  assert.equal(answer.code, 'NO_FREE_STATION')
  assert.doesNotMatch(answer.message, /--on/)

  const named = refusedJob(t, { 'lab-1': 'held' }, ['--on', 'lab-1'])
  assert.deepEqual(named.asked, [])
  assert.equal(named.answer.code, 'STATION_HELD')
})

test('a job on a station of another computer links it to this one', (t) => {
  const { linked } = refusedJob(t, { 'lab-1': 'clean', 'lab-2': 'clean' }, ['--on', 'lab-2'])
  assert.deepEqual(linked, ['lab-2'])
})

test('the node gives a free station to one computer, and a station in use only by name', (t) => {
  assert.match(refusedJob(t, { 'lab-1': 'clean' }).order, / free$/)
  assert.doesNotMatch(refusedJob(t, { 'lab-1': 'used' }, ['--on', 'lab-1']).order, /free/)
})
