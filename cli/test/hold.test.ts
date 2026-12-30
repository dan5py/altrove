import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { TestContext } from 'node:test'

import { runCli } from './run-cli.ts'

const free = {
  name: 'lab-1',
  running: true,
  image: 'station-base',
  address: 'localhost',
  t3Port: 4321,
  sshPort: 1234,
  state: 'clean',
  held: false,
}

const held = { ...free, state: 'used', held: true, heldSince: '2026-01-02T03:04:05.678Z' }
const ofAnotherComputer = { ...free, state: 'used' }

const job = {
  id: 'one',
  station: 'lab-1',
  project: 'app',
  workspace: '/home/ubuntu/code/app',
  mac: '/nowhere/app.lab-1',
  repos: [],
}

interface Setting {
  station: typeof free
  jobs?: unknown[]
  /** What the node answers to an order. */
  answer?: string
}

/** Runs `altrove` against a node with one station. Gives the orders that the node got. */
async function altrove(t: TestContext, args: string[], { station, jobs = [], answer }: Setting) {
  const home = mkdtempSync(join(tmpdir(), 'altrove-hold-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const state = join(home, '.local/state/altrove')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'jobs.json'), JSON.stringify(jobs))
  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes: { lab: { ssh: 'gate' } } }))

  writeFileSync(
    join(home, 'ssh'),
    `#!/bin/sh
    case "$*" in
      'gate status') echo '${JSON.stringify({ stations: [station], images: [] })}' ;;
      'gate '*) echo "$2" >> "$HOME/orders"; echo '${answer ?? 'null'}'; exit ${answer ? 1 : 0} ;;
      *) exit 99 ;;
    esac`,
    { mode: 0o700 }
  )

  const { status, stdout } = await runCli([...args, '--json'], {
    cwd: home,
    env: { HOME: home, PATH: home, ALTROVE_CONFIG: join(home, 'config.json') },
  })

  const orders = join(home, 'orders')

  return {
    status,
    answer: JSON.parse(stdout),
    orders: existsSync(orders) ? readFileSync(orders, 'utf8').trim().split('\n') : [],
  }
}

describe('hold', { concurrency: true }, () => {
  test('hold asks the node, so that every computer sees it', async (t) => {
    const { status, orders } = await altrove(t, ['hold', 'lab-1'], { station: free })
    assert.equal(status, 0)
    assert.deepEqual(orders, ['hold lab-1'])
  })

  test('a station with a job cannot be put on hold', async (t) => {
    const station = ofAnotherComputer
    const { answer, orders } = await altrove(t, ['hold', 'lab-1'], { station, jobs: [job] })
    assert.equal(answer.code, 'HAS_JOB')
    assert.deepEqual(orders, [])
  })

  test('list shows a station on hold, and since when', async (t) => {
    const { answer } = await altrove(t, ['list'], { station: held })
    assert.equal(answer.stations[0].state, 'held')
    assert.equal(answer.stations[0].startedAt, held.heldSince)
  })

  test('done has the node check and empty a station on hold', async (t) => {
    const { status, answer, orders } = await altrove(t, ['done', 'lab-1'], { station: held })
    assert.equal(status, 0)
    assert.equal(answer.state, 'free')
    assert.deepEqual(orders, ['reset lab-1 - later'])
  })

  test('done says why the node keeps a station on hold', async (t) => {
    const refusal = '{"error":"Unsaved work on lab-1"}'
    const { answer } = await altrove(t, ['done', 'lab-1'], { station: held, answer: refusal })
    assert.equal(answer.code, 'WORK_ON_STATION')
    assert.equal(answer.message, 'Unsaved work on lab-1')
  })

  test('done leaves alone the job of another computer', async (t) => {
    const { answer, orders } = await altrove(t, ['done', 'lab-1'], { station: ofAnotherComputer })
    assert.equal(answer.code, 'NO_JOB')
    assert.deepEqual(orders, [])
  })
})
