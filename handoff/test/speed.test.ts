import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs, { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { applySnapshot } from '../src/apply.ts'
import { readMac } from '../src/gate.ts'
import { unpack } from '../src/parcel.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { sync as syncJob } from '../src/sync.ts'
import { numbered, read, run, sync, world, write } from './setup.ts'
import type { World } from './setup.ts'

/** The orders that the station gets from now on. */
function ordersOf({ pair }: World): string[] {
  const orders: string[] = []
  const { snapshot, apply } = pair.station
  pair.station.snapshot = (...given) => {
    orders.push('snapshot')
    return snapshot(...given)
  }

  pair.station.apply = (...given) => {
    orders.push('apply')
    return apply(...given)
  }

  return orders
}

const quickly = (here: World) => syncJob(here.pair, new Set(['one'])).one!

test('an edit reaches a station that has not changed in one trip', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', 'first\n')
  sync(here.pair)

  const orders = ordersOf(here)

  write(here.mac, 'a.txt', 'second\n')
  run(here.mac, 'commit', '-qam', 'mine')
  write(here.mac, 'b.txt', 'third\n')
  assert.deepEqual(quickly(here), { state: 'to-station' })
  assert.deepEqual(orders, ['snapshot'])
  assert.equal(read(here.station, 'a.txt'), 'second\n')
  assert.equal(run(here.station, 'status', '--porcelain'), ' M b.txt')
  assert.equal(run(here.station, 'rev-parse', 'HEAD'), run(here.mac, 'rev-parse', 'HEAD'))
  assert.equal(readMac(here.station)!.unsent, false, 'a new turn has nothing to wait for')
  assert.deepEqual(quickly(here), { state: 'aligned' })
})

test('an offer does not touch a station that has changed, or where an agent works', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', 'first\n')
  sync(here.pair)

  write(here.mac, 'a.txt', 'mine\n')
  here.busy = () => true
  assert.equal(quickly(here).state, 'waiting')
  assert.equal(read(here.station, 'a.txt'), 'first\n')
  assert.equal(readMac(here.station)!.unsent, true)
  here.busy = () => false
  write(here.station, 'a.txt', 'agent\n')
  assert.equal(quickly(here).state, 'conflict')
  assert.equal(read(here.station, 'a.txt'), 'agent\n')
  assert.equal(read(here.mac, 'a.txt'), 'mine\n')
  assert.equal(readMac(here.station)!.unsent, true)
})

test('while an agent works its index is not touched', (t) => {
  const here = world(t)
  sync(here.pair)
  write(here.station, 'a.txt', 'half written\n')
  run(here.station, 'add', 'a.txt')
  write(here.mac, 'b.txt', 'mine\n')
  here.busy = () => true

  const index = readFileSync(join(here.station, '.git/index'))
  const refs = run(here.station, 'for-each-ref')

  assert.equal(quickly(here).state, 'waiting')
  assert.ok(readFileSync(join(here.station, '.git/index')).equals(index))
  assert.equal(run(here.station, 'for-each-ref'), refs)
})

test('a service that started before an update gets the answers that it knows', (t) => {
  const here = world(t)
  sync(here.pair)
  write(here.station, 'a.txt', 'agent\n')

  const [{ name, folder }] = here.pair.repos
  const last = run(here.mac, 'rev-parse', `refs/altrove/${name}/last`)
  const answer = here.pair.station.snapshot([{ name, folder, last }], { unsent: true })
  assert.deepEqual(answer, { [name]: takeSnapshot(here.station).id })
  assert.equal(readMac(here.station)!.unsent, true)
})

test('the same edit on both sides, with one more on the station', (t) => {
  const here = world(t)
  sync(here.pair)
  for (const repo of [here.mac, here.station]) write(repo, 'a.txt', 'same\n')
  write(here.station, 'b.txt', 'agent\n')
  assert.deepEqual(quickly(here), { state: 'merged' })
  assert.equal(read(here.mac, 'b.txt'), 'agent\n')
  assert.deepEqual(quickly(here), { state: 'aligned' })
})

test('what is too large for a message travels all the same', (t) => {
  const here = world(t)
  sync(here.pair)

  for (const [from, to] of [
    [here.mac, here.station],
    [here.station, here.mac],
  ] as const) {
    const content = randomBytes(5 * 1024 * 1024)
    writeFileSync(join(from, 'large.bin'), content)
    assert.match(quickly(here).state, /^to-/)
    assert.ok(readFileSync(join(to, 'large.bin')).equals(content))
  }
})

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

test('an error in a repository does not make another forget what has arrived', (t) => {
  const [one, two] = [world(t), world(t)]
  const job = one.pair
  run(two.mac, 'update-ref', 'refs/altrove/two/last', 'refs/altrove/one/last')
  job.repos.push({ ...two.pair.repos[0], name: 'two' })
  syncJob(job)

  // Git cannot write the ref that receives the agent's version.
  const lock = join(one.macRepo, '.git/refs/altrove/one/incoming.lock')

  write(one.station, 'a.txt', 'agent\n')
  write(two.mac, 'b.txt', 'draft\n')
  writeFileSync(lock, '')
  assert.throws(() => syncJob(job, new Set(['two'])))
  assert.equal(read(two.station, 'b.txt'), 'draft\n')

  write(two.mac, 'b.txt', numbered(40))
  rmSync(lock)
  syncJob(job, new Set(['two']))
  assert.equal(read(two.station, 'b.txt'), numbered(40))
  assert.equal(read(two.mac, 'b.txt'), numbered(40))
})

test('the same small edit on both sides leaves nothing for a turn to wait for', (t) => {
  const here = world(t)
  sync(here.pair)
  for (const repo of [here.mac, here.station]) write(repo, 'a.txt', 'same\n')
  assert.equal(quickly(here).state, 'aligned')
  assert.equal(readMac(here.station)!.unsent, false)
})

test('a station cannot make Git open another repository of this computer', (t) => {
  const [here, other] = [world(t), world(t)]
  const target = 'refs/altrove/one/incoming'
  const parcel = Buffer.from(`gitdir: ${join(other.macRepo, '.git')}\n`).toString('base64')
  assert.throws(() => unpack(here.mac, parcel, 'refs/heads/main', target), /not a Git bundle/)
  assert.equal(run(here.mac, 'for-each-ref', target), '')
})

test('a computer where Git refuses local repositories', (t) => {
  const here = world(t)
  sync(here.pair)
  for (const repo of [here.mac, here.station]) run(repo, 'config', 'protocol.file.allow', 'never')
  write(here.mac, 'a.txt', 'mine\n')
  assert.equal(quickly(here).state, 'to-station')
  write(here.station, 'a.txt', 'agent\n')
  assert.equal(quickly(here).state, 'to-mac')
})

test('an error in a repository of the station does not hide what another has taken', (t) => {
  const [one, two] = [world(t), world(t)]
  const job = one.pair
  run(two.mac, 'update-ref', 'refs/altrove/two/last', 'refs/altrove/one/last')
  job.repos.push({ ...two.pair.repos[0], name: 'two' })
  syncJob(job)
  write(two.station, '.git/refs/altrove/two/outgoing.lock', '')
  write(one.mac, 'new.txt', 'first\n')

  const edited = new Set(['one'])
  const results = syncJob(job, edited)
  assert.deepEqual([results.one!.state, results.two!.state], ['to-station', 'waiting'])
  write(one.mac, 'new.txt', 'second\n')
  assert.equal(syncJob(job, edited).one!.state, 'to-station')
  assert.equal(read(one.station, 'new.txt'), 'second\n')
})

test('new rules for line endings show in the files that they change', (t) => {
  const here = world(t)
  write(here.mac, '.gitattributes', 'a.txt text\n')
  write(here.mac, 'a.txt', 'one\r\n')
  run(here.mac, 'add', '-A')
  run(here.mac, 'commit', '-qm', 'rules')
  sync(here.pair)
  write(here.station, '.gitattributes', 'a.txt -text\n')
  run(here.station, 'commit', '-qam', 'other rules')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(run(here.mac, 'status', '--porcelain'), ' M a.txt')
})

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

test('a filter that starts to fail does not leave the old index with the new files', (t) => {
  const here = world(t)
  const broken = join(here.mac, '..', 'broken')
  run(here.mac, 'config', 'filter.fragile.clean', `test ! -e '${broken}' && cat`)

  // Writing b.txt breaks what reads c.txt, which stays as it is and whose times have changed.
  run(here.mac, 'config', 'filter.breaks.smudge', `touch '${broken}'; cat`)
  run(here.mac, 'config', 'filter.fragile.required', 'true')
  write(here.mac, 'c.txt', 'here\n')
  run(here.mac, 'add', 'c.txt')
  run(here.mac, 'commit', '-qm', 'one more file')

  writeFileSync(
    join(here.macRepo, '.git/info/attributes'),
    'c.txt filter=fragile\nb.txt filter=breaks\n'
  )

  sync(here.pair)
  write(here.station, 'b.txt', 'agent\n')
  run(here.station, 'commit', '-qam', 'by the agent')
  utimesSync(join(here.mac, 'c.txt'), 1, 1)
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(run(here.mac, 'rev-parse', 'HEAD'), run(here.station, 'rev-parse', 'HEAD'))
  assert.equal(run(here.mac, 'write-tree'), run(here.mac, 'rev-parse', 'HEAD^{tree}'))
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

test('new rules that are only staged show too', (t) => {
  const here = world(t)
  write(here.mac, '.gitattributes', 'a.txt text\n')
  write(here.mac, 'a.txt', 'one\r\n')
  run(here.mac, 'add', '-A')
  run(here.mac, 'commit', '-qm', 'rules')
  rmSync(join(here.mac, '.gitattributes'))
  sync(here.pair)
  write(here.station, '.gitattributes', 'a.txt -text\n')
  run(here.station, 'add', '.gitattributes')
  rmSync(join(here.station, '.gitattributes'))
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(run(here.mac, 'status', '--porcelain'), 'MD .gitattributes\n M a.txt')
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

test('an edit to a file left out of a sparse checkout', (t) => {
  const here = world(t)
  run(here.mac, 'sparse-checkout', 'set', '--no-cone', '/*', '!/b.txt')
  assert.ok(!existsSync(join(here.mac, 'b.txt')))
  assert.equal(sync(here.pair).state, 'aligned')
  write(here.station, 'b.txt', 'agent\n')
  run(here.station, 'commit', '-qam', 'by the agent')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(run(here.mac, 'show', 'HEAD:b.txt'), 'agent')
  assert.equal(sync(here.pair).state, 'aligned')
  assert.equal(read(here.station, 'b.txt'), 'agent\n')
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
