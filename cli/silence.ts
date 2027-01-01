// Tells the user that the station of a job has stopped answering, which the log alone would not show.
import { notify } from './desktop.ts'
import { place } from './placement.ts'

/** A station that restarts, or a network that changes, is silent for less. */
const LONG_MS = 2 * 60_000

/** Two checks are this far apart only if the computer was asleep. One can take two minutes, if the station is stuck. */
const SLEPT_MS = 3 * 60_000

/** Gives a function to call after each check. It notifies once for each time that the station stops answering. */
export function followSilence(station: string) {
  let since: number | undefined
  let checkedAt = 0
  let isTold = false

  return async (isUnreachable: boolean, now = Date.now()): Promise<void> => {
    const hasSlept = now - checkedAt > SLEPT_MS

    checkedAt = now

    if (!isUnreachable) {
      since = undefined
      isTold = false
      return
    }

    if (since === undefined || hasSlept) since = now
    if (isTold || now - since < LONG_MS) return

    // Before the answer of the node, or the next check would ask too.
    since = now
    isTold = await tell(station)
  }
}

/** Says nothing if the node is silent too: then it is usually this computer that is offline. */
async function tell(name: string): Promise<boolean> {
  const placed = await place(name).catch(() => undefined)
  if (!placed) return false

  const { running, outOfMemory } = placed.station

  if (!running) {
    notify(name, `${name} is off`, `Its job does not sync. Run: altrove start ${name}`)
  } else if (outOfMemory) {
    notify(
      name,
      `${name} is out of memory`,
      'Its job does not sync. Add memory with altrove resize'
    )
  } else {
    notify(name, `${name} does not answer`, 'It is on, but its job does not sync')
  }

  return true
}
