import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

import { nodeRevision } from '../revision.ts'

test('update leaves alone a node that has this version', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'altrove-update-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const answer = JSON.stringify({ stations: [], images: [], revision: nodeRevision() })

  const ssh = `#!/bin/sh
[ "$*" = 'node-one status' ] && echo '${answer}'`
  writeFileSync(join(home, 'ssh'), ssh, { mode: 0o700 })

  const nodes = { one: { ssh: 'node-one' }, off: { ssh: 'node-off' } }
  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes }))

  const { stdout, status } = spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, '../main.ts'), 'update', '--json'],
    {
      cwd: home,
      // Without the folders of the system: the test must not find the background sync of this computer and restart it.
      env: { HOME: home, PATH: home, ALTROVE_CONFIG: join(home, 'config.json') },
      encoding: 'utf8',
      timeout: 10_000,
    }
  )

  assert.equal(status, 1)
  assert.deepEqual(
    JSON.parse(stdout).parts.map(({ what, state }: Record<string, string>) => [what, state]),
    [
      ['background sync', 'current'],
      ['node one', 'current'],
      ['node off', 'failed'],
    ]
  )
})

test('update repairs a background sync that is installed and does not run', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'altrove-update-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  // It starts from a file that the update of a package manager has moved.
  const file = join(
    home,
    process.platform === 'darwin'
      ? 'Library/LaunchAgents/altrove.sync.plist'
      : '.config/systemd/user/altrove.service'
  )
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '/old/altrove/dist/cli/watch.js')

  const nodes = { off: { ssh: 'node-off' } }
  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes }))

  const stopped = `#!/bin/sh
case "$*" in print*|*is-active*) exit 1 ;; esac`

  for (const program of ['launchctl', 'systemctl']) {
    writeFileSync(join(home, program), stopped, { mode: 0o700 })
  }

  const { stdout } = spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, '../main.ts'), 'update', '--json'],
    {
      cwd: home,
      env: { HOME: home, PATH: home, ALTROVE_CONFIG: join(home, 'config.json') },
      encoding: 'utf8',
      timeout: 10_000,
    }
  )

  assert.equal(JSON.parse(stdout).parts[0].state, 'updated', stdout)
  assert.match(readFileSync(file, 'utf8'), /cli\/watch\.ts/)
})
