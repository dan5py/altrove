import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { unsharedEnvFiles } from '../../handoff/src/snapshot.ts'
import { read, run, world, write } from '../../handoff/test/setup.ts'
import { finishExchange, keepOtherBranches } from '../finish.ts'
import { addressOf, authorOf } from '../workspace.ts'

function copies(repo: string) {
  return run(repo, 'for-each-ref', '--format=%(refname)', 'refs/altrove/discarded/')
    .split('\n')
    .filter(Boolean)
}

test('each discard keeps the index and working files even on a retry of the same job', (t) => {
  const here = world(t)
  for (const value of ['first', 'second']) {
    write(here.mac, 'a.txt', value + ' staged\n')
    run(here.mac, 'add', 'a.txt')
    write(here.mac, 'a.txt', value + ' local\n')
    write(here.station, 'idea.txt', value + ' remote\n')
    finishExchange(here.pair, true)

    for (const repo of [here.mac, here.station]) {
      assert.equal(run(repo, 'status', '--porcelain'), '')
    }
  }

  const refs = copies(here.mac)
  assert.deepEqual(refs.map((ref) => run(here.mac, 'show', `${ref}:idea.txt`)).toSorted(), [
    'first remote',
    'second remote',
  ])
  for (const ref of refs) {
    const value = run(here.mac, 'show', `${ref}:idea.txt`).split(' ')[0]
    assert.equal(run(here.mac, 'show', `${ref}:a.txt`), `${value} local`)
    assert.equal(run(here.mac, 'show', `${ref}^2:a.txt`), `${value} staged`)
  }
})

test('a busy agent or conflicting edit stops a discard before cleanup', (t) => {
  const here = world(t)
  write(here.mac, 'a.txt', 'mine\n')
  write(here.station, 'a.txt', 'theirs\n')
  here.busy = () => true
  assert.throws(() => finishExchange(here.pair, true), /agent is working/)
  here.busy = () => false
  assert.throws(() => finishExchange(here.pair, true), { code: 'CONFLICT' })
  assert.equal(read(here.mac, 'a.txt'), 'mine\n')
  assert.equal(read(here.station, 'a.txt'), 'theirs\n')
  assert.deepEqual(copies(here.mac), [])
})

test('a blocked second repository leaves the first one intact', (t) => {
  const first = world(t)
  const second = world(t)
  const extra = { ...second.pair.repos[0], name: 'two' }
  run(extra.mac, 'update-ref', 'refs/altrove/two/last', 'refs/altrove/one/last')

  const job = { station: first.pair.station, repos: [...first.pair.repos, extra] }

  write(first.mac, 'a.txt', 'only on the Mac\n')
  write(extra.folder, 'config/.env.local', 'private-fixture')
  assert.throws(() => finishExchange(job, true), /config\/\.env\.local/)
  assert.equal(read(first.mac, 'a.txt'), 'only on the Mac\n')
  assert.notEqual(read(first.station, 'a.txt'), 'only on the Mac\n')
  assert.deepEqual(copies(first.mac), [])
})

test('a new configuration in the index still needs protection if the working file is gone', (t) => {
  const here = world(t)
  const blob = run(here.mac, 'rev-parse', 'HEAD:a.txt')
  run(here.mac, 'update-index', '--add', '--cacheinfo', '100644', blob, '.env.stage')
  assert.throws(() => finishExchange(here.pair, true), /\.env\.stage/)
  assert.equal(run(here.mac, 'rev-parse', ':.env.stage'), blob)
})

for (const side of ['mac', 'station'] as const) {
  test(`unshared configuration on the ${side} blocks both ways of finishing, with paths only`, (t) => {
    const here = world(t)
    write(here.mac, 'a.txt', 'mine\n')
    write(here[side], '.env', 'ignored-fixture')
    write(here[side], 'app/.env.local', 'untracked-fixture')
    write(here[side], '.env.sample', 'template-fixture')
    assert.deepEqual(unsharedEnvFiles(here[side]).toSorted(), ['.env', 'app/.env.local'])
    for (const discard of [false, true]) {
      assert.throws(
        () => finishExchange(here.pair, discard),
        (error) => {
          const message = (error as Error).message
          assert.ok(message.includes(join(here[side], '.env')))
          assert.ok(message.includes(join(here[side], 'app/.env.local')))
          assert.doesNotMatch(message, /fixture|\.env\.sample/)

          return true
        }
      )
    }

    assert.equal(read(here.mac, 'a.txt'), 'mine\n')
    assert.deepEqual(copies(here.mac), [])
  })
}

test('a branch of the station with the name of an option gets another name', (t) => {
  const here = world(t)
  const { mac, macRepo } = here
  const before = run(macRepo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')
  const commit = run(mac, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'of the agent')
  run(mac, 'update-ref', 'refs/altrove/one/heads/-M', commit)

  const repo = { name: 'one', source: macRepo, mac, folder: here.station, baseRef: 'main' }
  const [saved] = keepOtherBranches(repo)
  assert.match(saved!, /saved to branch agent-one-/)

  const after = run(macRepo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')
  const added = after.split('\n').filter((line) => !before.split('\n').includes(line))
  assert.deepEqual(added, [
    `refs/heads/agent-one-${run(macRepo, 'rev-parse', '--short', commit)} ${commit}`,
  ])
  assert.ok(before.split('\n').every((line) => after.includes(line)))
})

test('a branch of the station whose name differs only in capitals does not take the place of one here', (t) => {
  const here = world(t)
  const { mac, macRepo } = here
  const main = run(macRepo, 'rev-parse', 'main')
  const commit = run(mac, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'of the agent')
  run(macRepo, 'branch', '\u00c4pfel', main)
  run(mac, 'update-ref', 'refs/altrove/one/heads/MAIN', commit)
  run(mac, 'update-ref', 'refs/altrove/one/heads/\u00e4pfel', commit)

  // As after a clone. A loose branch would stop Git from making the other one.
  run(macRepo, 'pack-refs', '--all')

  const repo = { name: 'one', source: macRepo, mac, folder: here.station, baseRef: 'main' }
  const saved = keepOtherBranches(repo).join('\n')
  assert.match(saved, /saved to branch MAIN-one-/)
  assert.equal(run(macRepo, 'rev-parse', 'refs/heads/main'), main)
  assert.equal(run(macRepo, 'rev-parse', 'refs/heads/\u00c4pfel'), main)
})

test('a station does not get the password in the address of the remote', (t) => {
  const { macRepo } = world(t)

  const addresses = [
    ['HTTPS://me:p@ss@example.com/app.git', 'HTTPS://example.com/app.git'],
    ['ssh://git:pass@example.com:22/app.git', 'ssh://git@example.com:22/app.git'],
    ['ssh://git@example.com:22/app.git', 'ssh://git@example.com:22/app.git'],
    ['git@example.com:me/app.git', 'git@example.com:me/app.git'],
  ]

  for (const [full = '', shown] of addresses) {
    run(macRepo, 'remote', 'set-url', 'origin', full)
    assert.equal(addressOf({ source: macRepo }), shown)
  }
})

test('a station gets the author that the project has here, if there is one', (t) => {
  const { macRepo } = world(t)

  run(macRepo, 'config', 'user.name', "Mac O'Name")
  assert.deepEqual(authorOf({ source: macRepo }), [
    ['user.name', "Mac O'Name"],
    ['user.email', 'mac@example.com'],
  ])

  run(macRepo, 'config', 'user.name', '')
  assert.deepEqual(authorOf({ source: macRepo }), [['user.email', 'mac@example.com']])
})
