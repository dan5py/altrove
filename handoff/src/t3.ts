import { spawnSync } from 'node:child_process'

import type { Activity, Agent } from './station.ts'

interface Thread {
  title: string
  turn: 'running' | 'queued' | 'none'
  /** Missing on a station whose image is older. */
  asking?: boolean
}

function isThread(value: unknown): value is Thread {
  if (
    !value ||
    typeof value !== 'object' ||
    !('title' in value) ||
    typeof value.title !== 'string'
  ) {
    return false
  }

  return (
    'turn' in value &&
    (value.turn === 'running' || value.turn === 'queued' || value.turn === 'none')
  )
}

export function t3Activity(folder: string): Activity {
  const run = spawnSync('t3-threads', [folder], { encoding: 'utf8', timeout: 45_000 })
  if (run.error || run.status !== 0) {
    return {
      state: 'unknown',
      reason: `cannot tell whether T3 Code is idle: ${run.error?.message ?? run.stderr.trim()}`,
    }
  }

  const invalid = {
    state: 'unknown',
    reason: 'cannot tell whether T3 Code is idle: invalid thread list',
  } as const

  let threads: unknown
  try {
    threads = JSON.parse(run.stdout)
  } catch {
    return invalid
  }

  if (!Array.isArray(threads) || !threads.every(isThread)) return invalid

  const active = threads.filter((thread) => thread.turn !== 'none')
  const asking = active.find((thread) => thread.asking)
  const first = asking ?? active[0]
  if (!first) return { state: 'idle' }

  return {
    state: 'busy',
    singleRunningTurn: active.length === 1 && first.turn === 'running',
    ...describe(first),
  }
}

function describe({ title, turn, asking }: Thread): { reason: string; agent?: Agent } {
  if (asking) return { reason: `agent waiting for you on "${title}"`, agent: 'asking' }
  if (turn === 'queued') return { reason: `message queued on "${title}"` }

  return { reason: `agent working on "${title}"`, agent: 'working' }
}
