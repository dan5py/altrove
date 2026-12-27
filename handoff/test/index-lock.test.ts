import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs, { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'

import { applySnapshot } from '../src/apply.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { sync as syncJob } from '../src/sync.ts'
import { numbered, read, run, sync, world, write } from './setup.ts'

test('nothing can be staged while the files move', (t) => {
  const here = world(t)
  sync(here.pair)

  // Git runs it for every file that it writes: here it stages an edit and puts the file back, as somebody could.
  const said = join(here.mac, '..', 'said')
  const script = join(here.mac, '..', 'stage.sh')
  writeFileSync(
    script,
    `cd '${here.mac}'; unset GIT_INDEX_FILE GIT_DIR GIT_WORK_TREE; echo mine > b.txt
    git add b.txt 2>'${said}'; echo $? >>'${said}'; git show :b.txt > b.txt; cat`
  )

  run(here.mac, 'config', 'filter.stage.smudge', `sh '${script}'`)
  writeFileSync(join(here.macRepo, '.git/info/attributes'), 'a.txt filter=stage\n')
  write(here.station, 'a.txt', 'agent\n')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.match(readFileSync(said, 'utf8'), /index\.lock[^]*\n128\n$/, 'he is told that it failed')
  assert.equal(run(here.mac, 'status', '--porcelain'), ' M a.txt')
})

test('an index locked by somebody else stops an exchange before any file moves', (t) => {
  const here = world(t)
  const current = takeSnapshot(here.mac)
  write(here.station, 'a.txt', 'agent\n')

  const target = takeSnapshot(here.station)
  run(here.station, 'update-ref', 'refs/tmp/x', target.id)
  run(here.mac, 'fetch', '-q', here.station, 'refs/tmp/x')

  const lock = join(here.macRepo, '.git/worktrees/mac/index.lock')
  writeFileSync(lock, '')
  assert.equal(applySnapshot(here.mac, current, target).done, false)
  assert.equal(read(here.mac, 'a.txt'), numbered(40))
  assert.ok(existsSync(lock))
})

test('a lock left by an exchange that was stopped goes away by itself', (t) => {
  const here = world(t)
  const { pid } = spawnSync('true')
  const lock = join(here.macRepo, '.git/worktrees/mac/index.lock')
  writeFileSync(lock, `altrove ${pid}`)
  write(here.station, 'a.txt', 'agent\n')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.ok(!existsSync(lock))
  writeFileSync(lock, `altrove ${process.pid}`)
  assert.equal(sync(here.pair).state, 'aligned')
  assert.ok(!existsSync(lock), 'also one that this process could not remove')
  writeFileSync(lock, `altrove ${process.ppid}`)
  assert.equal(sync(here.pair).state, 'waiting', 'one that is still in use stays')
  utimesSync(lock, 1, 1)
  assert.equal(sync(here.pair).state, 'aligned', 'after a restart another program can have that id')
})

test('a lock left behind does not hold up what comes from the station', (t) => {
  const here = world(t)
  sync(here.pair)

  const lock = join(here.macRepo, '.git/worktrees/mac/index.lock')
  for (const owner of [spawnSync('true').pid, process.pid]) {
    writeFileSync(lock, `altrove ${owner}`)
    write(here.station, 'a.txt', `${owner}\n`)

    // Nothing edited on the Mac, so its side is not looked at before the write.
    assert.equal(syncJob(here.pair, new Set()).one!.state, 'to-mac')
    assert.ok(!existsSync(lock))
  }
})

test('an abandoned lock is removed once, because the next one can be of Git', (t) => {
  const here = world(t)
  sync(here.pair)
  write(here.station, 'a.txt', 'agent\n')

  const lock = join(here.macRepo, '.git/worktrees/mac/index.lock')
  writeFileSync(lock, `altrove ${spawnSync('true').pid}`)

  const steps: string[] = []
  const { rmSync: remove, linkSync: link } = fs
  t.mock.method(fs, 'rmSync', (path: string, options: object) => {
    if (path === lock) steps.push('remove')
    remove(path, options)
  })

  t.mock.method(fs, 'linkSync', (from: string, to: string) => {
    if (to === lock) steps.push('take')
    link(from, to)
  })

  syncBuiltinESMExports()

  try {
    assert.equal(syncJob(here.pair, new Set()).one!.state, 'to-mac')
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }

  assert.deepEqual(steps, ['remove', 'take', 'remove'])
})

test('if he removes the lock by hand, the one that Git makes stays, and so does what he stages', (t) => {
  const here = world(t)
  sync(here.pair)

  // While a.txt is written, he removes the lock and stages a file, and another Git command starts.
  const lock = join(here.macRepo, '.git/worktrees/mac/index.lock')
  const script = join(here.mac, '..', 'force.sh')
  writeFileSync(
    script,
    `cd '${here.mac}'; unset GIT_INDEX_FILE GIT_DIR GIT_WORK_TREE; rm '${lock}'
    echo mine > new.txt; git add new.txt; echo 'of Git' > '${lock}'; cat`
  )

  run(here.mac, 'config', 'filter.force.smudge', `sh '${script}'`)
  writeFileSync(join(here.macRepo, '.git/info/attributes'), 'a.txt filter=force\n')
  write(here.station, 'a.txt', 'agent\n')
  assert.throws(() => sync(here.pair), /Somebody removed/)
  assert.equal(readFileSync(lock, 'utf8'), 'of Git\n')
  rmSync(lock)

  assert.equal(sync(here.pair).state, 'merged')
  assert.equal(read(here.station, 'new.txt'), 'mine\n')
  assert.equal(run(here.mac, 'status', '--porcelain'), ' M a.txt\nA  new.txt')
})
