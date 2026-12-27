import assert from 'node:assert/strict'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { readMac } from '../src/gate.ts'
import { localStation } from '../src/station.ts'
import { adopt, restore, sync as syncJob } from '../src/sync.ts'
import { numbered, read, run, settle, sync, world, write } from './setup.ts'

const status = (repo: string) => run(repo, 'status', '--porcelain')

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
