// Tells the user that npm has a newer Altrove. It installs nothing: a new version can need the password of a node, or
// have breaking changes.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

import { looksForNewVersions } from './config.ts'
import { notify } from './desktop.ts'
import { readJson, writeJson } from './json-file.ts'
import { ageOf, isRelease, VERSION } from './versions.ts'

const LATEST = 'https://registry.npmjs.org/altrove/latest'
const DAY_MS = 24 * 60 * 60_000

export const HOW_TO_UPDATE =
  'update the package, then run altrove update: https://github.com/dan5py/altrove/blob/main/docs/stations.md#updates'

const STATE = join(homedir(), '.local/state/altrove/new-version.json')
const State = z.object({ checkedAt: z.number(), latest: z.string() })

/** For the background service, which calls it often: it asks npm once a day, and notifies once for each version. */
export async function tellOfNewVersion(here = VERSION): Promise<void> {
  // A clone has no version to compare.
  if (!isRelease(here) || !looksForNewVersions()) return

  const before = lastAnswer()

  // The clock can have been ahead then.
  if (Math.abs(Date.now() - before.checkedAt) < DAY_MS) return

  const latest = await latestVersion()
  if (!latest) return

  writeJson(STATE, { checkedAt: Date.now(), latest })

  if (latest !== before.latest && ageOf(latest, here) === 'newer') {
    // No station can have this name, with a capital.
    notify('Altrove', `Altrove ${latest} is available`, 'To see how to update, run: altrove doctor')
  }
}

/** The version to update to, if the last answer of npm has a newer one. Asks nothing. */
export function newVersion(here = VERSION): string | undefined {
  if (!looksForNewVersions()) return undefined

  const { latest } = lastAnswer()

  return ageOf(latest, here) === 'newer' ? latest : undefined
}

/** A file that cannot be read counts as none: it must not stop the doctor, and the next answer replaces it. */
function lastAnswer(): z.output<typeof State> {
  const none = { checkedAt: 0, latest: '' }

  try {
    return readJson(STATE, State, none)
  } catch {
    return none
  }
}

/** Nothing if npm does not answer, for example without a connection: the next call tries again. */
async function latestVersion(): Promise<string | undefined> {
  try {
    const answer = await fetch(LATEST, { signal: AbortSignal.timeout(10_000) })
    if (!answer.ok) return undefined

    const { version } = z.object({ version: z.string() }).parse(await answer.json())

    return isRelease(version) ? version : undefined
  } catch {
    return undefined
  }
}
