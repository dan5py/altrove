// Runs on the station as a hook of a coding agent: `turn-hook.ts <agent> start` before a message reaches the
// model, `turn-hook.ts <agent> end` when the turn is over. Reads the hook's JSON from stdin.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { deliveryInstructions, SETUP_PROCESS, WAIT_FOR_SETUP } from './delivery.ts'
import { beforeTurn, inTurn, turnEnds, turnStarts, workspaceOf } from './gate.ts'

interface HookInput {
  cwd?: string
  /** Antigravity only: false while background work of the turn is still running. */
  fullyIdle?: boolean
}

const [agent, step, given] = process.argv.slice(2)

/**
 * Lets the message through with the order to answer only with the reason. T3 on the phone shows the notice of a
 * blocked message as one closed line without the reason, and he is on the phone when the Mac is away.
 */
function answerOnly(reason: string) {
  return tell(
    `This folder is not up to date, so the task must wait. Do not use any tool and do not start the task. Reply only with this message, in the language the user writes in: ${reason}`
  )
}

function tell(text: string): object {
  return agent === 'antigravity'
    ? { injectSteps: [{ systemMessage: { systemMessage: text } }] }
    : { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } }
}

/** Keeps the agent from installing the dependencies a second time while `prepare.sh` is at it. */
function setupNote(): string {
  const state = join(homedir(), '.local/state/altrove/prepare')
  const [what, detail] = existsSync(state) ? readFileSync(state, 'utf8').trim().split(/ (.*)/s) : []

  // Nobody writes the end if the station stopped during the installation.
  return what === 'running' && spawnSync('pgrep', ['-f', SETUP_PROCESS]).status === 0
    ? `The project's dependencies are still being installed in the background (${detail}). Do not install them yourself: if you need them, wait with exactly this command: ${WAIT_FOR_SETUP}; cat ${state}`
    : ''
}

async function start(folder: string): Promise<object> {
  // It asks before every call to the model.
  if (agent === 'antigravity' && inTurn(folder)) return {}

  const gate = await beforeTurn(folder)
  if (!gate.open) return answerOnly(gate.reason)

  const lock = spawnSync('flock', [
    '-w',
    '10',
    folder,
    process.execPath,
    fileURLToPath(import.meta.url),
    agent!,
    'locked-start',
    folder,
  ])
  if (lock.status !== 0 && inTurn(folder)) return {}
  if (lock.status !== 0) {
    return answerOnly(
      "The sync with the user's computer did not finish in time. Repeat the request."
    )
  }

  const context = [setupNote(), lock.stdout.toString().trim()].filter(Boolean).join('\n')

  return context ? tell(context) : {}
}

if (step === 'locked-start') {
  // Another thread of the job can be at work already. Antigravity asks before every call to the model.
  if (agent !== 'antigravity' || !inTurn(given!)) console.info(deliveryInstructions())
  turnStarts(given!)
} else {
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput
  const workspace = input.cwd && workspaceOf(input.cwd)
  let output = {}
  if (workspace) {
    if (step === 'start') output = await start(workspace)
    else if (input.fullyIdle !== false) turnEnds(workspace)
  }

  console.info(JSON.stringify(output))
}
