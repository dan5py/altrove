import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { applySnapshot } from '../src/apply.ts'
import { signUnpublished } from '../src/sign.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { numbered, read, run, settle, sync, world, write } from './setup.ts'

const status = (repo: string) => run(repo, 'status', '--porcelain')

test('uncommitted, staged, new and deleted files arrive as they are', (t) => {
  const here = world(t)
  write(here.station, 'a.txt', numbered(40).replace('line 3\n', 'agent\n'))
  run(here.station, 'add', 'a.txt')

  write(
    here.station,
    'a.txt',
    numbered(40).replace('line 3\n', 'agent\n').replace('line 30\n', 'agent later\n')
  )

  write(here.station, 'new dir/perché.txt', 'new\n')
  rmSync(join(here.station, 'b.txt'))

  const before = status(here.station)

  assert.deepEqual(sync(here.pair), { state: 'to-mac' })
  assert.equal(status(here.mac), before)
  assert.equal(read(here.mac, 'new dir/perché.txt'), 'new\n')
  assert.ok(!existsSync(join(here.mac, 'b.txt')))
  assert.deepEqual(sync(here.pair), { state: 'aligned' })
})

test('commits arrive as commits', (t) => {
  const here = world(t)
  write(here.station, 'a.txt', 'changed\n')
  run(here.station, 'commit', '-qam', 'by the agent')
  write(here.station, 'b.txt', 'not committed\n')
  assert.deepEqual(sync(here.pair), { state: 'to-mac' })
  assert.equal(run(here.mac, 'rev-parse', 'HEAD'), run(here.station, 'rev-parse', 'HEAD'))
  assert.equal(status(here.mac), ' M b.txt')
})

test('edits on the Mac go back, and edits in different places are merged', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', numbered(40).replace('line 1\n', 'mine\n'))
  assert.deepEqual(sync(here.pair), { state: 'to-station' })
  assert.match(read(here.station, 'a.txt'), /mine/)

  write(here.mac, 'a.txt', read(here.mac, 'a.txt').replace('line 5\n', 'mine again\n'))
  write(here.station, 'a.txt', read(here.station, 'a.txt').replace('line 35\n', 'agent\n'))
  run(here.station, 'commit', '-qam', 'by the agent')
  assert.deepEqual(sync(here.pair), { state: 'merged' })
  for (const repo of [here.mac, here.station]) {
    const text = read(repo, 'a.txt')
    for (const part of ['mine\n', 'mine again\n', 'agent\n']) assert.ok(text.includes(part))
    assert.equal(status(repo), ' M a.txt')
  }
})

test('the same line changed on both sides stops without touching either', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', numbered(40).replace('line 9\n', 'mine\n'))
  write(here.station, 'a.txt', numbered(40).replace('line 9\n', 'agent\n'))

  const result = sync(here.pair)
  assert.ok(result.state === 'conflict' && result.paths.includes('a.txt'))
  assert.match(read(here.mac, 'a.txt'), /mine/)
  assert.match(read(here.station, 'a.txt'), /agent/)
  assert.ok(run(here.mac, 'show', `${result.theirs}:a.txt`).includes('agent'))

  write(here.mac, 'a.txt', numbered(40).replace('line 9\n', 'both\n'))

  // The agent went on in another file: settling the version he saw must not touch what he did not see.
  write(here.station, 'b.txt', 'agent, later\n')

  const again = settle(here.pair, result.theirs)
  assert.ok(again.state === 'conflict' && again.theirs !== result.theirs)
  assert.equal(read(here.station, 'b.txt'), 'agent, later\n')

  assert.equal(settle(here.pair, again.theirs).state, 'merged')
  for (const repo of [here.mac, here.station]) {
    assert.match(read(repo, 'a.txt'), /both/)
    assert.equal(read(repo, 'b.txt'), 'agent, later\n', 'what only the agent changed stays')
  }
})

test('nothing moves while the agent works', (t) => {
  const here = world(t)
  here.busy = () => true
  write(here.mac, 'a.txt', 'mine\n')
  write(here.station, 'b.txt', 'half written')
  assert.equal(sync(here.pair).state, 'waiting')
  assert.equal(read(here.mac, 'b.txt'), numbered(40))
  here.busy = () => false
  assert.equal(sync(here.pair).state, 'merged')
})

test('a turn that starts halfway through the exchange is not touched', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', numbered(40).replace('line 1\n', 'mine\n'))
  write(here.station, 'a.txt', numbered(40).replace('line 30\n', 'agent\n'))

  let calls = 0
  here.busy = () => ++calls === 2

  assert.equal(sync(here.pair).state, 'waiting')
  assert.doesNotMatch(read(here.station, 'a.txt'), /mine/)
  assert.match(read(here.mac, 'a.txt'), /agent/)

  // The agent goes on right next to its earlier change, which the Mac already has.
  write(
    here.station,
    'a.txt',
    read(here.station, 'a.txt').replace('agent\n', 'agent\nagent again\n')
  )

  assert.equal(sync(here.pair).state, 'merged')
  for (const repo of [here.mac, here.station]) {
    assert.match(read(repo, 'a.txt'), /mine\n[^]*agent\nagent again\n/)
  }
})

test('a merge in progress is left alone', (t) => {
  const here = world(t)
  writeFileSync(
    join(here.macRepo, '.git/worktrees/mac/MERGE_HEAD'),
    run(here.mac, 'rev-parse', 'HEAD') + '\n'
  )

  write(here.station, 'a.txt', 'agent\n')
  assert.equal(sync(here.pair).state, 'waiting')
})

test('secrets and ignored files stay where they are', (t) => {
  const here = world(t)
  write(here.station, '.env', 'KEY=1\n')
  write(here.station, 'app/.env.local', 'KEY=2\n')
  write(here.station, 'app/.env.example', 'KEY=\n')
  write(here.station, 'node_modules/x/index.js', 'x\n')
  sync(here.pair)
  assert.ok(existsSync(join(here.mac, 'app/.env.example')))
  for (const path of ['.env', 'app/.env.local', 'node_modules']) {
    assert.ok(!existsSync(join(here.mac, path)))
  }

  assert.ok(!run(here.mac, 'log', '--all', '--name-only', '--format=').includes('.env.local'))
})

test('an ignored file on the Mac is never overwritten', (t) => {
  const here = world(t)
  write(here.mac, '.env', 'MINE=1\n')
  write(here.station, '.env', 'AGENT=1\n')
  run(here.station, 'add', '-f', '.env')
  write(here.station, 'node_modules/x.js', 'x\n')
  run(here.station, 'add', '-f', 'node_modules/x.js')
  write(here.mac, 'node_modules/x.js', 'mine\n')

  const result = sync(here.pair)
  assert.ok(result.state === 'conflict' && result.kind === 'would-overwrite')
  assert.deepEqual(result.paths, ['node_modules/x.js'], 'a staged .env does not even travel')
  assert.equal(read(here.mac, '.env'), 'MINE=1\n')
})

test('an ignored file on the Mac is not replaced by a folder', (t) => {
  const here = world(t)
  writeFileSync(join(here.macRepo, '.git/info/exclude'), 'data\n')
  write(here.mac, 'data', 'mine\n')
  write(here.station, 'data/x.txt', 'agent\n')

  const result = sync(here.pair)
  assert.ok(result.state === 'conflict' && result.kind === 'would-overwrite')
  assert.deepEqual(result.paths, ['data'])
  assert.equal(read(here.mac, 'data'), 'mine\n')
})

test('different ignore rules on the two sides do not read as a deletion', (t) => {
  const here = world(t)
  writeFileSync(join(here.macRepo, '.git/info/exclude'), 'notes.log\n')
  write(here.station, 'notes.log', 'kept\n')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(sync(here.pair).state, 'aligned')
  write(here.mac, 'notes.log', 'edited\n')
  assert.equal(sync(here.pair).state, 'to-station')
  assert.equal(read(here.station, 'notes.log'), 'edited\n')
})

test('a file edited between the check and the write is not lost', (t) => {
  const here = world(t)
  const current = takeSnapshot(here.mac)
  write(here.station, 'a.txt', 'agent\n')

  const target = takeSnapshot(here.station)
  run(here.station, 'update-ref', 'refs/tmp/x', target.id)
  run(here.mac, 'fetch', '-q', here.station, 'refs/tmp/x')
  write(here.mac, 'a.txt', 'typed just now\n')
  assert.equal(applySnapshot(here.mac, current, target).done, false)
  assert.equal(read(here.mac, 'a.txt'), 'typed just now\n')
})

test('hooks and commands coming from the station do not run on the Mac', (t) => {
  const here = world(t)
  const proof = join(here.mac, '..', 'proof')
  write(here.macRepo, '.git/hooks/reference-transaction', `#!/bin/sh\ntouch '${proof}'\n`)
  execFileSync('chmod', ['+x', join(here.macRepo, '.git/hooks/reference-transaction')])
  write(here.station, 'a.txt', 'agent\n')
  run(here.station, 'commit', '-qam', 'by the agent')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.ok(!existsSync(proof))
})

test('signing keeps the files and the station follows', (t) => {
  const here = world(t)
  const key = join(here.mac, '..', 'key')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
  write(here.mac, '../signers', `mac@example.com ${read(here.mac, '../key.pub')}`)
  run(here.mac, 'config', 'gpg.format', 'ssh')
  run(here.mac, 'config', 'user.signingkey', key)
  run(here.mac, 'config', 'gpg.ssh.allowedSignersFile', join(here.mac, '..', 'signers'))

  for (const number of [1, 2]) {
    write(here.station, 'a.txt', `version ${number}\n`)
    run(here.station, 'commit', '-qam', `step ${number}`, '-m', 'Body with an accent: perché')
  }

  write(here.station, 'b.txt', 'still going\n')
  sync(here.pair)

  const authors = run(here.mac, 'log', '--format=%an %ad %B', 'origin/main..')

  assert.equal(signUnpublished(here.mac), 2)
  assert.equal(run(here.mac, 'log', '--format=%G?', 'origin/main..'), 'G\nG')
  assert.equal(run(here.mac, 'log', '--format=%an %ad %B', 'origin/main..'), authors)
  assert.equal(signUnpublished(here.mac), 0)

  assert.equal(sync(here.pair).state, 'to-station')
  assert.equal(run(here.station, 'rev-parse', 'HEAD'), run(here.mac, 'rev-parse', 'HEAD'))
  assert.equal(status(here.station), ' M b.txt')
})
