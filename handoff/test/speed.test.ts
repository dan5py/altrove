import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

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
