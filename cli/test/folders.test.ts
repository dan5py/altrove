import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { revisionOf } from '../revision.ts'

// It is read when the modules load.
const home = mkdtempSync(join(tmpdir(), 'altrove-home-'))
process.env.HOME = home
after(() => rmSync(home, { recursive: true, force: true }))

const { matching, runningOn } = await import('../run-there.ts')

test('a folder of this computer has its match on the station', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'altrove-run-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const at = (path: string) => {
    mkdirSync(join(root, path), { recursive: true })
    return join(root, path)
  }

  const repo = { name: 'api', source: at('app/api'), mac: at('app.lab-2/api'), folder: '/code/api' }

  const job = {
    id: 'one',
    station: 'lab-2',
    project: 'app',
    workspace: '/code',
    mac: at('app.lab-2'),
    repos: [{ ...repo, baseRef: '' }],
  }

  assert.equal(matching(job, at('app.lab-2')), '/code')
  assert.equal(matching(job, at('app.lab-2/api/src')), '/code/api/src')
  assert.equal(matching(job, at('app/api/src')), '/code/api/src')
  assert.equal(matching(job, at('app')), '/code')
})

test('the commands that altrove run has open are found, by station', () => {
  const folder = join(home, '.local/state/altrove/running')

  assert.deepEqual(runningOn('lab-1'), [])

  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, String(process.pid)), 'lab-1\npnpm dev')

  // No process has an id this high.
  writeFileSync(join(folder, '999999999'), 'lab-1\npnpm build')

  assert.deepEqual(runningOn('lab-1'), ['pnpm dev'])
  assert.deepEqual(runningOn('lab-12'), [])
  assert.deepEqual(readdirSync(folder), [String(process.pid)])
})

test('a revision changes with content, names and permissions, not with what is excluded', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'altrove-revision-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))

  const write = (name: string, text: string, mode = 0o644) => {
    rmSync(join(folder, name), { force: true })
    writeFileSync(join(folder, name), text, { mode })

    return revisionOf(folder, ['README.md'])
  }

  const first = write('gate', 'one')
  assert.equal(write('README.md', 'text'), first)
  assert.notEqual(write('gate', 'two'), first)
  assert.notEqual(write('gate', 'one', 0o755), first)
  assert.equal(write('gate', 'one'), first)
})

test('commands work from a folder that was removed, and folder ones report no job', (t) => {
  const box = mkdtempSync(join(tmpdir(), 'altrove-gone-'))
  t.after(() => rmSync(box, { recursive: true, force: true }))

  writeFileSync(join(box, 'config.json'), JSON.stringify({ nodes: { one: { ssh: 'gate' } } }))

  writeFileSync(
    join(box, 'ssh'),
    `#!/bin/sh
    [ "$*" = 'gate status' ] && echo '{"stations":[],"images":[]}'`,
    { mode: 0o700 }
  )

  const cli = resolve(import.meta.dirname, '../main.ts')

  const fromGone = (...args: string[]) => {
    const gone = join(box, `gone-${args[0]}`)
    mkdirSync(gone)

    const result = spawnSync(
      '/bin/sh',
      [
        '-c',
        'cd "$1" && "$2" -e "fs.rmdirSync(process.argv[1])" "$1" && shift && exec "$@"',
        '_',
        gone,
        process.execPath,
        cli,
        ...args,
        '--json',
      ],
      {
        env: { HOME: box, PATH: box, ALTROVE_CONFIG: join(box, 'config.json') },
        encoding: 'utf8',
        // Only for a command that hangs: the macOS runners of GitHub can take 10 s.
        timeout: 30_000,
      }
    )

    return { status: result.status, answer: JSON.parse(result.stdout) }
  }

  const listed = fromGone('list')
  assert.equal(listed.status, 0)
  assert.deepEqual(listed.answer.stations, [])

  const ended = fromGone('done')
  assert.equal(ended.status, 1)
  assert.equal(ended.answer.code, 'NO_JOB')
})
