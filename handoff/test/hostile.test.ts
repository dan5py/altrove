import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { line } from '../src/git.ts'
import { pack } from '../src/parcel.ts'
import type { Station } from '../src/station.ts'
import { restore, sync as syncJob } from '../src/sync.ts'
import { run, sync, world, write } from './setup.ts'
import type { World } from './setup.ts'

// Whoever controls a station can answer anything. These tests send what Git itself would never make.

type Entry = [mode: string, name: string, id: string]

function hash(repo: string, type: 'blob' | 'tree', content: Buffer | string): string {
  const args = ['-C', repo, 'hash-object', '-t', type, '-w', '--stdin', '--literally']
  return execFileSync('git', args, { input: content, encoding: 'utf8' }).trim()
}

/** In the order that Git wants, where a folder counts as if it ended with a slash. */
const inOrder = ([mode, name]: Entry) => Buffer.from(mode === '40000' ? `${name}/` : name)

/** A tree with these entries, whatever they are. */
function tree(repo: string, entries: Entry[]): string {
  return hash(
    repo,
    'tree',
    Buffer.concat(
      entries
        .toSorted((a, b) => Buffer.compare(inOrder(a), inOrder(b)))
        .flatMap(([mode, name, id]) => [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, 'hex')])
    )
  )
}

/** Answers with a snapshot of these files, on this branch, next to the ones that are there. */
function answer(here: World, entries: Entry[], branch = 'work') {
  const { station, mac } = here
  const head = run(station, 'rev-parse', 'HEAD')

  const old = run(station, 'ls-tree', 'HEAD')
    .split('\n')
    .map((line): Entry => {
      const [, mode = '', id = '', name = ''] = /^(\d+) \w+ (\w+)\t(.*)$/.exec(line)!
      return [mode, name, id]
    })

  const files = tree(station, [...old, ...entries])
  const commit = (...args: string[]) => run(station, 'commit-tree', ...args)
  const index = commit(`${head}^{tree}`, '-p', head, '-m', 'index')
  const id = commit(files, '-p', head, '-p', index, '-m', branch)
  run(station, 'update-ref', 'refs/altrove/one/outgoing', id)

  const last = run(mac, 'rev-parse', 'refs/altrove/one/last')

  run(station, 'fetch', '-q', mac, 'refs/altrove/one/last')

  const parcel = pack(station, 'refs/altrove/one/outgoing', last, 1e9)!

  const hostile: Partial<Station> = {
    snapshot: () => ({ one: { id, parcel } }) as never,
    apply: () => ({ one: { done: true } }) as never,
  }

  return () => syncJob({ ...here.pair, station: { ...here.pair.station, ...hostile } as Station })
}

/** Everything in the folder that contains the worktree, with links as links. */
function outside(here: World): string[] {
  const root = join(here.mac, '..')
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !/\/(objects|refs|logs|station|worktrees)(\/|$)|altrove-index/.test(path))
    .filter((path) => !path.startsWith(`${here.mac}/`))
    .toSorted()
}

const content = 'echo hacked\n'

const NAMES: [what: string, entries: (repo: string, blob: string) => Entry[]][] = [
  ['the folder above', (repo, blob) => [['40000', '..', tree(repo, [['100644', 'evil', blob]])]]],
  ['a path in the name', (_, blob) => [['100644', '../evil', blob]]],
  ['an absolute path', (_, blob) => [['100644', '/tmp/altrove-evil', blob]]],
  [
    'the folder of Git',
    (repo, blob) => [['40000', '.git', tree(repo, [['100755', 'evil', blob]])]],
  ],
  [
    'the same in capitals',
    (repo, blob) => [['40000', '.GIT', tree(repo, [['100755', 'evil', blob]])]],
  ],
  [
    'the same with an invisible letter',
    (repo, blob) => [['40000', '.g\u200cit', tree(repo, [['100755', 'evil', blob]])]],
  ],
  [
    'a link and a folder with the same name',
    (repo, blob) => [
      ['120000', 'dir', hash(repo, 'blob', '..')],
      ['40000', 'dir', tree(repo, [['100644', 'evil', blob]])],
    ],
  ],
]

test('an answer made by hand arrives, so the ones below fail for what is in them', (t) => {
  const here = world(t)
  const blob = hash(here.station, 'blob', content)
  const result = answer(here, [['40000', 'dir', tree(here.station, [['100644', 'good', blob]])]])()
  assert.equal(result.one?.state, 'to-mac')
  assert.equal(readFileSync(join(here.mac, 'dir/good'), 'utf8'), content)
})

for (const [what, entries] of NAMES) {
  test(`nothing is written outside the worktree: ${what}`, (t) => {
    const here = world(t)
    const before = outside(here)
    const attack = answer(here, entries(here.station, hash(here.station, 'blob', content)))
    assert.throws(attack, /^Error: git fetch failed/)

    assert.deepEqual(outside(here), before)
    assert.ok(!existsSync('/tmp/altrove-evil'))

    const git = readFileSync(join(here.mac, '.git'), 'utf8')
    assert.match(git, /^gitdir: /)
  })
}

test('a link and a folder that differ in capitals do not lead outside', (t) => {
  const here = world(t)
  const before = outside(here)
  const blob = hash(here.station, 'blob', content)

  // Good for Git, and one place on the disk of a Mac.
  answer(here, [
    ['120000', 'DIR', hash(here.station, 'blob', '..')],
    ['40000', 'dir', tree(here.station, [['100644', 'evil', blob]])],
  ])()

  assert.deepEqual(outside(here), before)
})

test('a link that becomes a folder is not followed', (t) => {
  const here = world(t)
  const target = join(here.mac, '..', 'private')
  mkdirSync(target)
  writeFileSync(join(target, 'file'), 'mine\n')

  const { station } = here
  execFileSync('ln', ['-s', target, join(station, 'dir')])
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.ok(lstatSync(join(here.mac, 'dir')).isSymbolicLink())

  execFileSync('rm', [join(station, 'dir')])
  write(station, 'dir/file', content)
  sync(here.pair)
  assert.equal(readFileSync(join(target, 'file'), 'utf8'), 'mine\n')
})

test('a branch with the name of an option or of another ref is refused', (t) => {
  const here = world(t)

  const refs = () =>
    run(
      here.macRepo,
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/heads',
      'refs/remotes',
      'refs/tags'
    )

  const before = refs()
  for (const branch of [
    '-D',
    '--force',
    '../remotes/origin/main',
    'a..b',
    'x.lock',
    'a b',
    '@{-1}',
    'HEAD',
  ]) {
    const attack = answer(here, [], branch)
    assert.throws(attack, /Not a branch name/, branch)

    assert.equal(refs(), before, branch)
    assert.equal(run(here.mac, 'symbolic-ref', 'HEAD'), 'refs/heads/work', branch)
  }
})

test('a commit from an old history, with a date and an author that Git would refuse now, arrives', (t) => {
  const here = world(t)
  const { station } = here
  const [tree, parent] = ['HEAD^{tree}', 'HEAD'].map((name) => run(station, 'rev-parse', name))
  const text = `tree ${tree}\nparent ${parent}\nauthor someone 0 +051800\ncommitter A <a@b> 0 +0000\n\nold\n`
  const args = ['-C', station, 'hash-object', '-t', 'commit', '-w', '--stdin', '--literally']
  const old = execFileSync('git', args, { input: text, encoding: 'utf8' }).trim()
  run(station, 'reset', '-q', '--hard', old)

  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(run(here.mac, 'rev-parse', 'HEAD'), old)
})

test('a branch that was here before the job does not follow the station', (t) => {
  const here = world(t)
  run(here.macRepo, 'branch', 'staging', 'origin/main')
  run(here.station, 'switch', '-qc', 'staging')
  write(here.station, 'a.txt', 'agent\n')
  run(here.station, 'commit', '-qam', 'agent')

  const before = run(here.macRepo, 'rev-parse', 'staging')
  const result = sync(here.pair)
  assert.ok(result.state === 'conflict' && result.kind === 'branch')
  assert.deepEqual(result.paths, ['staging'])
  assert.equal(run(here.macRepo, 'rev-parse', 'staging'), before)
  assert.equal(run(here.mac, 'branch', '--show-current'), 'work')

  run(here.mac, 'switch', '-q', 'staging')
  assert.equal(sync(here.pair).state, 'merged', 'the user takes it into the job')
  assert.equal(readFileSync(join(here.mac, 'a.txt'), 'utf8'), 'agent\n')

  run(here.station, 'switch', '-q', 'work')
  assert.equal(sync(here.pair).state, 'to-mac', 'the job can go back to its own branch')
  assert.equal(run(here.mac, 'branch', '--show-current'), 'work')
})

test('Git LFS does not download what the station asks for', (t) => {
  const here = world(t)
  const proof = join(here.mac, '..', 'proof')
  run(here.mac, 'config', 'filter.lfs.smudge', `echo "$GIT_LFS_SKIP_SMUDGE" > '${proof}'; cat`)
  write(here.station, '.gitattributes', '*.bin filter=lfs\n')
  write(here.station, 'a.bin', 'pointer\n')
  assert.equal(sync(here.pair).state, 'to-mac')
  assert.equal(readFileSync(proof, 'utf8'), '1\n')

  run(here.station, 'add', '.')
  run(here.station, 'commit', '-qm', 'by the agent')
  sync(here.pair)
  rmSync(proof)
  rmSync(here.mac, { recursive: true })
  restore(here.pair.repos[0], here.macRepo)
  assert.equal(readFileSync(proof, 'utf8'), '1\n', 'nor when the worktree comes back')
})

test('the way to reach a station does not depend on the environment', (t) => {
  const here = world(t)

  process.env.GIT_SSH_COMMAND = 'ssh -A'
  t.after(() => delete process.env.GIT_SSH_COMMAND)

  assert.match(
    line(here.mac, ['-c', 'alias.show-ssh=!echo $GIT_SSH_COMMAND', 'show-ssh']),
    /ForwardAgent=no/
  )
})
