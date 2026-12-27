import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { beforeTurn, heardFromMac, isTurnWaiting, turnEnds, turnStarts } from '../src/gate.ts'
import { read, sync, world, write } from './setup.ts'

const quick = { patienceMs: 1_500, pollMs: 20 }

test('a turn waits for an edit saved just before the message', async (t) => {
  const here = world(t)
  sync(here.pair)

  // T3 already shows the thread as active while its hook waits.
  here.busy = () => true
  write(here.mac, 'a.txt', 'just saved\n')
  here.pair.station.announce()

  const gate = beforeTurn(here.station, quick)

  await sleep(100)
  assert.ok(isTurnWaiting(here.station))
  assert.equal(sync(here.pair).state, 'to-station')
  assert.deepEqual(await gate, { open: true })
  assert.equal(read(here.station, 'a.txt'), 'just saved\n')

  turnStarts(here.station)
  write(here.mac, 'a.txt', 'typed during the turn\n')
  assert.equal(sync(here.pair).state, 'waiting')
  assert.deepEqual(
    await beforeTurn(here.station, quick),
    { open: true },
    'a message during the turn passes at once'
  )
  assert.equal(sync(here.pair).state, 'waiting', 'and lets no exchange in')
  turnEnds(here.station)
  here.busy = () => false
  assert.equal(sync(here.pair).state, 'to-station')
})

test('with the Mac away the turn goes on, unless it had edits to send', async (t) => {
  const here = world(t)
  const longAgo = Date.now() - 60 * 60_000
  heardFromMac(here.station, false, longAgo)
  assert.deepEqual(await beforeTurn(here.station, quick), { open: true })
  heardFromMac(here.station, true, longAgo)
  assert.equal((await beforeTurn(here.station, quick)).open, false)
  assert.ok(!isTurnWaiting(here.station))
  assert.deepEqual(
    await beforeTurn(here.station, quick),
    { open: true },
    'the second time it goes on'
  )
})

test('with nothing to wait for the turn starts at once', async (t) => {
  const here = world(t)
  sync(here.pair)

  const start = Date.now()

  assert.deepEqual(await beforeTurn(here.station, quick), { open: true })
  assert.ok(Date.now() - start < 300)
})
