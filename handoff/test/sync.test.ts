import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { applySnapshot } from '../src/apply.ts'
import { readMac } from '../src/gate.ts'
import { signUnpublished } from '../src/sign.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { localStation } from '../src/station.ts'
import { adopt, restore, sync as syncJob } from '../src/sync.ts'
import { numbered, read, run, settle, sync, world, write } from './setup.ts'
import type { World } from './setup.ts'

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

test('commits made on both sides are reported, and his can win', (t) => {
  const here = world(t)
  for (const [repo, file] of [
    [here.mac, 'a.txt'],
    [here.station, 'b.txt'],
  ] as const) {
    write(repo, file, 'changed\n')
    run(repo, 'commit', '-qam', file)
  }

  const result = sync(here.pair)
  assert.ok(result.state === 'conflict' && result.kind === 'history')

  const agents = run(here.station, 'rev-parse', 'HEAD')

  // A branch of the user with the name that the commits of the agent would get.
  const name = `work-agent-${agents.slice(0, 7)}`
  run(here.mac, 'branch', name, 'HEAD')

  const own = run(here.mac, 'rev-parse', name)

  assert.equal(settle(here.pair, result.theirs).state, 'merged')
  assert.equal(run(here.station, 'rev-parse', 'HEAD'), run(here.mac, 'rev-parse', 'HEAD'))
  assert.equal(run(here.mac, 'rev-parse', name), own)
  assert.equal(
    run(here.mac, 'rev-parse', `${name}-2`),
    agents,
    'the commits of the agent keep a branch'
  )
  for (const repo of [here.mac, here.station]) assert.equal(read(repo, 'b.txt'), 'changed\n')
})

test('a new branch on one side is followed by the other', (t) => {
  const here = world(t)
  run(here.station, 'switch', '-qc', 'feat/next')
  write(here.station, 'a.txt', 'on the new branch\n')
  run(here.station, 'commit', '-qam', 'next')
  write(here.mac, 'b.txt', 'typed meanwhile\n')
  assert.equal(sync(here.pair).state, 'merged')
  for (const repo of [here.mac, here.station]) {
    assert.equal(run(repo, 'branch', '--show-current'), 'feat/next')
    assert.equal(status(repo), ' M b.txt')
  }

  assert.equal(
    run(here.mac, 'rev-parse', 'work'),
    run(here.mac, 'rev-parse', 'origin/main'),
    'the old branch stays where it was'
  )

  run(here.mac, 'stash', '-q')
  run(here.mac, 'switch', '-q', 'work')
  assert.equal(sync(here.pair).state, 'to-station')
  assert.equal(run(here.station, 'branch', '--show-current'), 'work')
  assert.equal(read(here.station, 'a.txt'), numbered(40))
})

test('a branch open elsewhere on the Mac is not taken', (t) => {
  const here = world(t)
  run(here.station, 'switch', '-q', 'main')
  write(here.station, 'a.txt', 'agent\n')

  const result = sync(here.pair)
  assert.ok(result.state === 'conflict' && result.kind === 'branch')
  assert.equal(run(here.mac, 'branch', '--show-current'), 'work')
  assert.equal(read(here.mac, 'a.txt'), numbered(40))
})

test('a job with several repositories exchanges each on its own', (t) => {
  const [one, two, three] = [world(t), world(t), world(t)]

  const repos = [one, two, three].map((here, i) => ({
    name: `repo-${i}`,
    mac: `${here.mac}-job`,
    folder: here.station,
  }))

  // The three stations stand for three folders of one workspace.
  const job = { station: localStation(one.station, () => undefined), repos }
  for (const here of [one, two, three]) run(here.station, 'switch', '-qc', 'job')

  repos.forEach((repo, i) =>
    adopt(repo, [one, two, three][i]!.macRepo, 'job', run(repo.folder, 'rev-parse', 'HEAD'))
  )

  assert.deepEqual(
    Object.values(syncJob(job)).map(({ state }) => state),
    ['aligned', 'aligned', 'aligned']
  )

  write(repos[0]!.mac, 'a.txt', 'mine\n')
  write(two.station, 'a.txt', 'agent\n')
  write(repos[2]!.mac, 'a.txt', 'mine\n')
  write(three.station, 'a.txt', 'agent\n')

  const results = syncJob(job)
  assert.deepEqual(
    [results['repo-0']!.state, results['repo-1']!.state, results['repo-2']!.state],
    ['to-station', 'to-mac', 'conflict']
  )
  assert.equal(read(one.station, 'a.txt'), 'mine\n')
  assert.equal(read(repos[1]!.mac, 'a.txt'), 'agent\n')
  assert.ok(readMac(one.station)!.unsent, 'the edit in conflict has not arrived')

  // Only the repositories said to be edited are looked at on the Mac.
  write(repos[0]!.mac, 'a.txt', 'mine 2\n')
  write(repos[1]!.mac, 'a.txt', 'mine 2\n')
  syncJob(job, new Set(['repo-1']))
  assert.equal(read(two.station, 'a.txt'), 'mine 2\n')
  assert.equal(read(one.station, 'a.txt'), 'mine\n')
})

test('a worktree deleted by hand comes back with what the last exchange had', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', 'mine, not committed\n')
  assert.equal(sync(here.pair).state, 'to-station')
  write(here.station, 'b.txt', 'agent, later\n')
  rmSync(here.mac, { recursive: true })
  restore(here.pair.repos[0], here.macRepo)
  assert.equal(read(here.mac, 'a.txt'), 'mine, not committed\n')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(read(here.mac, 'b.txt'), 'agent, later\n')
})

test('a worktree that comes back does not make Git forget one on a disk that is away', (t) => {
  const here = world(t)
  const other = `${here.mac}-other`
  run(here.macRepo, 'worktree', 'add', '-q', '-b', 'other', other)
  write(other, 'a.txt', 'staged\n')
  run(other, 'add', 'a.txt')

  renameSync(other, `${other}-away`)
  rmSync(here.mac, { recursive: true })
  restore(here.pair.repos[0], here.macRepo)
  renameSync(`${other}-away`, other)

  assert.equal(status(here.mac), '')
  assert.equal(status(other), 'M  a.txt')
})

test('a .env that is only staged stays staged when something arrives', (t) => {
  const here = world(t)
  write(here.mac, '.env', 'KEY=1\n')
  run(here.mac, 'add', '-f', '.env')
  rmSync(join(here.mac, '.env'))

  write(here.station, 'a.txt', 'agent\n')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(run(here.mac, 'show', ':.env'), 'KEY=1')
  assert.equal(existsSync(join(here.station, '.env')), false)
  assert.equal(sync(here.pair).state, 'aligned')
})

test('a .env that is only staged is not replaced by one of the station', (t) => {
  const here = world(t)
  write(here.mac, '.env', 'KEY=mine\n')
  run(here.mac, 'add', '-f', '.env')
  rmSync(join(here.mac, '.env'))

  write(here.station, '.env', 'KEY=agent\n')
  run(here.station, 'add', '-f', '.env')
  run(here.station, 'commit', '-qm', 'by the agent')

  const result = sync(here.pair)
  assert.ok(result.state === 'conflict' && result.kind === 'would-overwrite')
  assert.deepEqual(result.paths, ['.env'])
  assert.equal(run(here.mac, 'show', ':.env'), 'KEY=mine')
})

test('what was staged in a worktree that is gone is kept', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', 'staged\n')
  run(here.mac, 'add', 'a.txt')
  rmSync(here.mac, { recursive: true })
  restore(here.pair.repos[0], here.macRepo)

  const kept = run(here.macRepo, 'for-each-ref', '--format=%(refname)', 'refs/altrove/discarded/')
  assert.equal(run(here.macRepo, 'show', `${kept}:a.txt`), 'staged')
})

test('renames survive an edit on the other side', (t) => {
  const here = world(t)
  renameSync(join(here.station, 'a.txt'), join(here.station, 'renamed.txt'))
  write(here.mac, 'a.txt', numbered(40).replace('line 7\n', 'mine\n'))
  assert.equal(sync(here.pair).state, 'merged')
  assert.match(read(here.mac, 'renamed.txt'), /mine/)
})

/** What he does to a file in conflict: his lines, after the ones that only the station has. */
function keepBothVersions({ mac, station }: World, name: string): void {
  const mine = read(mac, name).split('\n')
  const theirs = read(station, name).split('\n')
  const missing = theirs.filter((text) => text.startsWith('token-') && !mine.includes(text))
  write(mac, name, [...missing, ...mine].join('\n'))
}

test('random edits on both sides never lose a line', (t) => {
  const seed = Number(process.env.SEED ?? Date.now() % 100000)
  t.diagnostic(`SEED=${seed}`)

  let state = seed

  const random = (max: number) => (
    (state = (state * 1103515245 + 12345) % 2147483648),
    Math.floor((state / 2147483648) * max)
  )

  const here = world(t)
  const written: string[] = []
  const counts: Record<string, number> = {}

  // Sometimes a turn starts between reading the station and writing to it.
  here.busy = () => random(6) === 0

  for (let step = 0; step < 150; step++) {
    const repo = random(2) ? here.mac : here.station
    const file = ['a.txt', 'b.txt'][random(2)]!
    const action = random(10)
    if (action < 5) {
      const lines = read(repo, file).split('\n')
      const token = `token-${step}`
      lines.splice(random(lines.length), 0, token)
      write(repo, file, lines.join('\n'))
      written.push(token)
    } else if (action < 6) run(repo, 'add', '-A')
    else if (action < 7) run(repo, 'commit', '-q', '--allow-empty', '-am', `step ${step}`)
    else {
      const result = sync(here.pair)
      counts[result.state] = (counts[result.state] ?? 0) + 1

      if (result.state === 'conflict') {
        keepBothVersions(here, 'a.txt')
        keepBothVersions(here, 'b.txt')
        assert.notEqual(settle(here.pair, result.theirs).state, 'conflict')
      }

      const texts = ['a.txt', 'b.txt'].flatMap((name) => [
        read(here.mac, name),
        read(here.station, name),
      ])

      const lines = new Set(texts.flatMap((text) => text.split('\n')))
      const lost = written.filter((token) => !lines.has(token))
      assert.deepEqual(lost, [], `lost at step ${step}`)
    }
  }

  t.diagnostic(JSON.stringify(counts))
})
