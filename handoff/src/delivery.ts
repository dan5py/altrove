import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Matches `prepare.sh` alone. Without the start of the line it would also match a shell that has this text in its
 * command, and a wait would never end.
 */
export const SETUP_PROCESS = '^bash /tmp/altrove-prepare'
export const WAIT_FOR_SETUP = `while pgrep -f '${SETUP_PROCESS}' >/dev/null; do sleep 0.5; done`

/** Tells the agent how to hand its work to someone who follows several agents and reads the last message first. */
export function deliveryInstructions(): string {
  const state = join(homedir(), '.local/state/altrove/prepare')
  const failed = existsSync(state) && readFileSync(state, 'utf8').startsWith('failed')

  return [
    ...(failed
      ? [
          `When this job started, installing the project's dependencies failed: see ${state}.log. If that still limits your work, say so in your last message.`,
        ]
      : []),
    'The user follows several agents at once and may read only your last message in this thread. When you finish or need an answer, say in it: what this job is about and where it stands, how to try it, what you checked and what failed or was not checked, and the decision you need with your recommendation. If nothing waits for the user, say so.',
    // T3 stops what an agent started when it closes the agent's session, for example to update itself. It finds the
    // servers of a thread by this variable. A background task would keep the turn open, and with it the exchange.
    "If there is something to see in a browser, leave its server running. Start it only like this, so that it outlives your session and T3 lists it for the user: systemd-run --user --collect --same-dir --setenv=T3CODE_THREAD_ID bash -lc 'COMMAND'. Give the user the exact page as http://localhost:PORT/PAGE, never with this machine's address: T3 opens it on their computer.",
  ].join('\n')
}
