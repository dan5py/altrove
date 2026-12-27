import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { turnEnds, turnStarts } from '../src/gate.ts'

const PROGRAM = fileURLToPath(new URL('../src/turn-watch.ts', import.meta.url))

test('the end of a turn is told at once, and the program leaves with the connection', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'turns-'))
  process.env.ALTROVE_STATE = join(workspace, 'state')
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  turnStarts(workspace)

  const child = spawn(process.execPath, [PROGRAM, workspace], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })

  let said = ''
  child.stdout.on('data', (text) => (said += text))

  // It does not say when it is ready.
  await sleep(1_000)
  assert.equal(said, '')
  turnEnds(workspace)
  await once(child.stdout, 'data')
  assert.equal(said, 'end\n')

  child.stdin.end()
  assert.deepEqual(await once(child, 'exit'), [0, null])
})
