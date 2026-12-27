import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { heardFromMac, inTurn, turnStarts } from '../src/gate.ts'
import { answer, blocked } from '../src/station.ts'
import type { Activity } from '../src/station.ts'
import { t3Activity } from '../src/t3.ts'

const idle = () => ({ state: 'idle' }) as const
const running = (): Activity => ({ state: 'busy', reason: 'busy', singleRunningTurn: true })
const unknown = (): Activity => ({ state: 'unknown', reason: 'lost contact' })

function setup(t: TestContext) {
  const workspace = mkdtempSync(join(tmpdir(), 'activity-'))
  process.env.ALTROVE_STATE = join(workspace, 'state')
  t.after(() => rmSync(workspace, { recursive: true, force: true }))

  const waiting = () => {
    heardFromMac(workspace, true)

    const state = process.env.ALTROVE_STATE!
    writeFileSync(join(state, readdirSync(state)[0]!, 'waiting'), String(Date.now()))
  }

  return { workspace, waiting }
}

test('a missing T3 executable cannot certify that an agent is idle', (t) => {
  const { workspace } = setup(t)
  const path = process.env.PATH
  process.env.PATH = workspace

  try {
    assert.equal(t3Activity(workspace).state, 'unknown')
  } finally {
    process.env.PATH = path
  }
})

test('loss of contact preserves the active turn and prevents both exchange steps', (t) => {
  const { workspace } = setup(t)
  turnStarts(workspace)

  const snapshot = { command: 'snapshot' as const, workspace, repos: [], unsent: true }
  assert.deepEqual(answer(snapshot, unknown), { unavailable: 'lost contact' })
  assert.deepEqual(answer({ command: 'apply', workspace, changes: [], unsent: false }, unknown), {
    unavailable: 'lost contact',
  })
  assert.ok(inTurn(workspace))
  assert.deepEqual(answer(snapshot, idle), {})
  assert.ok(!inTurn(workspace))
})

test('a start hook can receive edits but cannot authorize a release', (t) => {
  const { workspace, waiting } = setup(t)
  waiting()
  assert.equal(blocked(workspace, running, false), undefined)
  for (const probe of [running, idle, unknown]) {
    const result = answer(
      { command: 'apply', workspace, changes: [], unsent: false, releasing: true },
      probe
    )
    assert.ok('unavailable' in result)
  }

  assert.deepEqual(blocked(workspace, unknown, false), { unavailable: 'lost contact' })

  const several = (): Activity => ({
    state: 'busy',
    reason: 'multiple turns',
    singleRunningTurn: false,
  })
  assert.ok(blocked(workspace, several, false))
  turnStarts(workspace)
  waiting()
  assert.ok(blocked(workspace, running, false))
})
