import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { RepoResult } from '../../handoff/src/sync.ts'

// The list of jobs is in the home folder, which the module reads when it loads.
const home = mkdtempSync(join(tmpdir(), 'altrove-jobs-'))
process.env.HOME = home

const { load, noteResults } = await import('../jobs.ts')

test('a conflict stays noted as he saw it while the agent works', (t) => {
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const repo = {
    name: 'one',
    mac: '/mac',
    folder: '/station',
    source: '/source',
    baseRef: 'refs/heads/main',
  }

  const job = {
    id: 'job',
    station: 'lab-1',
    project: 'app',
    workspace: '/station',
    mac: '/mac',
    repos: [repo],
  }

  mkdirSync(join(home, '.local/state/altrove'), { recursive: true })
  writeFileSync(join(home, '.local/state/altrove/jobs.json'), JSON.stringify([job]))

  const note = (result: RepoResult, shown: boolean) => {
    noteResults(job, { one: result }, shown)
    return load()[0]!.repos[0]!.conflict
  }

  const conflict = (theirs: string): RepoResult => ({
    state: 'conflict',
    kind: 'files',
    paths: ['a.txt'],
    theirs,
  })

  assert.equal(note(conflict('first'), true), 'first')
  assert.equal(note({ state: 'waiting', reason: 'the agent is working' }, false), 'first')
  assert.equal(note(conflict('second'), false), 'first', 'the background exchange shows nothing')
  assert.equal(note(conflict('second'), true), 'second')
  assert.equal(note({ state: 'merged' }, false), undefined)

  // From a station that says what it wants. The list of jobs must stay readable.
  note({ state: 'waiting', reason: 'busy', agent: 'other' as 'working' }, false)
  assert.equal(load()[0]!.waiting, 'busy')
  assert.equal(load()[0]!.agent, undefined)
})
