import assert from 'node:assert/strict'
import { existsSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { applySnapshot } from '../src/apply.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { sync as syncJob } from '../src/sync.ts'
import { numbered, read, run, sync, world, write } from './setup.ts'
import type { World } from './setup.ts'

const quickly = (here: World) => syncJob(here.pair, new Set(['one'])).one!

test('a quick snapshot sees an edit made in the same second as the one before, also later', async (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', 'one\n')
  run(here.mac, 'add', 'a.txt')
  takeSnapshot(here.mac, undefined, { quick: true })
  write(here.mac, 'a.txt', 'two\n')
  await sleep(1_500)

  const { files } = takeSnapshot(here.mac, undefined, { quick: true })
  assert.equal(run(here.mac, 'show', `${files}:a.txt`), 'two')
})

test('a branch moved back to where Git has nothing to pack', (t) => {
  const here = world(t)
  const start = run(here.mac, 'rev-parse', 'HEAD')
  run(here.mac, 'reset', '-q', '--hard', 'refs/altrove/one/last')
  assert.equal(quickly(here).state, 'to-station')
  run(here.mac, 'reset', '-q', '--hard', start)
  assert.equal(quickly(here).state, 'to-station')
  assert.equal(run(here.station, 'rev-parse', 'HEAD'), start)
})

test('a quick snapshot sees an edit that keeps the size and the time of the file', (t) => {
  const here = world(t)
  const file = join(here.mac, 'a.txt')
  write(here.mac, 'a.txt', 'one\n')

  for (const text of ['two\n', 'six\n', 'ten\n']) {
    const { atime, mtime } = statSync(file)

    takeSnapshot(here.mac, undefined, { quick: true })
    write(here.mac, 'a.txt', text)
    utimesSync(file, atime, mtime)

    const { files } = takeSnapshot(here.mac, undefined, { quick: true })
    assert.equal(run(here.mac, 'show', `${files}:a.txt`), text.trim())
  }
})

test('a quick snapshot sees an edit when Git is told to trust the index', (t) => {
  const here = world(t)
  run(here.mac, 'config', 'core.ignoreStat', 'true')
  assert.equal(quickly(here).state, 'aligned')
  write(here.mac, 'a.txt', 'mine\n')
  assert.equal(quickly(here).state, 'to-station')
  assert.equal(read(here.station, 'a.txt'), 'mine\n')
})

test('a full snapshot also sees what leaves no trace on the files, and corrects the quick ones', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', 'one\r\n')

  const before = takeSnapshot(here.mac, undefined, { quick: true })

  // Changes what Git makes of the file, and not the file.
  writeFileSync(join(here.macRepo, '.git/info/attributes'), '*.txt text\n')
  run(here.mac, 'add', 'b.txt')

  const full = takeSnapshot(here.mac)
  assert.notEqual(full.id, before.id)
  assert.equal(takeSnapshot(here.mac, undefined, { quick: true }).id, full.id)
})

test('a damaged index of the last snapshot is not used', (t) => {
  const here = world(t)
  const { id } = takeSnapshot(here.mac)
  const known = run(here.mac, 'rev-parse', '--path-format=absolute', '--git-path', 'altrove-index')
  assert.ok(existsSync(known))
  for (const text of ['', 'not an index']) {
    writeFileSync(known, text)
    assert.equal(takeSnapshot(here.mac, undefined, { quick: true }).id, id)
  }
})

test('files that Git was told not to look at travel, and what arrives in them shows', (t) => {
  for (const flag of ['--skip-worktree', '--assume-unchanged']) {
    const here = world(t)
    write(here.mac, 'a.txt', 'staged\n')
    run(here.mac, 'add', 'a.txt')
    run(here.mac, 'update-index', flag, 'a.txt')
    write(here.mac, 'a.txt', 'hidden\n')
    assert.equal(sync(here.pair).state, 'to-station')
    assert.equal(read(here.station, 'a.txt'), 'hidden\n')

    run(here.station, 'reset', '-q')
    write(here.station, 'a.txt', 'agent\n')
    assert.equal(sync(here.pair).state, 'to-mac')
    assert.equal(read(here.mac, 'a.txt'), 'agent\n')
    assert.equal(run(here.mac, 'status', '--porcelain'), ' M a.txt')
  }
})

test('an empty file marked with `git add -N` is staged when the station stages it', (t) => {
  const here = world(t)
  sync(here.pair)
  for (const repo of [here.mac, here.station]) write(repo, 'empty.txt', '')
  run(here.mac, 'add', '-N', 'empty.txt')
  run(here.station, 'add', 'empty.txt')
  quickly(here)

  for (const repo of [here.mac, here.station]) {
    assert.equal(run(repo, 'status', '--porcelain'), 'A  empty.txt')
  }
})

test('an edit made between the check and the write stops it, also with a known index', (t) => {
  const here = world(t)
  const current = takeSnapshot(here.mac)
  write(here.station, 'a.txt', numbered(3))

  const target = takeSnapshot(here.station)
  run(here.station, 'update-ref', 'refs/tmp/x', target.id)
  run(here.mac, 'fetch', '-q', here.station, 'refs/tmp/x')
  takeSnapshot(here.mac, undefined, { quick: true })
  write(here.mac, 'a.txt', 'typed just now\n')
  assert.equal(applySnapshot(here.mac, current, target).done, false)
  assert.equal(read(here.mac, 'a.txt'), 'typed just now\n')
})
