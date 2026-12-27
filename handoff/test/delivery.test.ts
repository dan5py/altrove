import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

function home(t: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), 'altrove-delivery-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))

  return folder
}

function stub(folder: string, name: string, script: string): void {
  writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`, { mode: 0o700 })
}

const module = (path: string) => JSON.stringify(resolve(import.meta.dirname, path))

test('the agent hears that the setup failed only when it did', (t) => {
  const folder = home(t)

  const instructions = () =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { deliveryInstructions } = await import(${module('../src/delivery.ts')}); process.stdout.write(deliveryInstructions())`,
      ],
      { env: { ...process.env, HOME: folder }, encoding: 'utf8' }
    ).stdout
  assert.match(instructions(), /last message/)

  const state = join(folder, '.local/state/altrove')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'prepare'), 'done \n')
  assert.doesNotMatch(instructions(), /dependencies failed/)
  writeFileSync(join(state, 'prepare'), 'failed see the log\n')
  assert.match(instructions(), /dependencies failed/)
})

test('a second thread of the job is told too, but an agent that asks at every step only once', (t) => {
  const folder = home(t)

  const start = (agent: string) =>
    spawnSync(
      process.execPath,
      [resolve(import.meta.dirname, '../src/turn-hook.ts'), agent, 'locked-start', folder],
      {
        env: { ...process.env, HOME: folder, ALTROVE_STATE: join(folder, 'state') },
        encoding: 'utf8',
      }
    ).stdout
  assert.match(start('claude'), /last message/)
  assert.match(start('codex'), /last message/)
  assert.equal(start('antigravity').trim(), '')
})

test('the project on the station takes the name it has here, also when T3 kept it from an earlier job', async (t) => {
  const folder = home(t)
  const repo = join(folder, 'app')
  stub(folder, 't3', `echo "$@" >> ${join(folder, 'titles')}; [ "$2" != add ]`)

  // The command for the station runs here. The preparation has nothing to install.
  // A login shell puts the folders of the system first, and with them the real t3.
  writeFileSync(join(folder, '.bash_profile'), `export PATH='${folder}':"$PATH"\n`)
  stub(folder, 'ssh', 'while [ "$1" = -o ]; do shift 2; done; shift; exec sh -c "$*"')

  const job = { station: 'lab-1', workspace: repo, repos: [{ folder: repo }] }

  const run = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { showInT3 } = await import(${module('../../cli/t3.ts')}); await showInT3(${JSON.stringify(job)}, "Anna's shop")`,
    ],
    {
      env: { ...process.env, HOME: folder, PATH: `${folder}:${process.env.PATH}` },
      encoding: 'utf8',
    }
  )
  assert.equal(run.status, 0, run.stderr)

  const titles = join(folder, 'titles')
  const seen = () => (existsSync(titles) ? readFileSync(titles, 'utf8').trim().split('\n') : [])
  for (let i = 0; i < 200 && seen().length < 2; i++) await sleep(20)

  assert.deepEqual(seen(), [`project add ${repo}`, `project rename ${repo} Anna's shop`])
})
