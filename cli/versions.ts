import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { ROOT } from '../handoff/src/root.ts'
import { Problem } from './problem.ts'
import { run } from './run.ts'

/** Of Altrove. A clone has no release number: see CONTRIBUTING.md. */
export const VERSION = (
  JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }
).version

/** Where `git merge-tree` and the checks of what a station sends do all that the exchange needs. */
const GIT = [2, 45] as const

const REMEDY = 'upgrade to Git 2.45 or newer'

/** With an older one a job would start, and its work could not come back. */
export async function requireGit(): Promise<void> {
  const { version, remedy } = await checkGit()
  if (remedy) throw new Problem('OLD_GIT', `Git ${version} is too old: ${remedy}`)
}

export async function checkGit(): Promise<{ version: string; remedy?: string }> {
  const version = String(/[\d.]+/.exec(await run('git', ['--version'])))
  return isAtLeast(version, ...GIT) ? { version } : { version, remedy: REMEDY }
}

const byNumber = new Intl.Collator('en', { numeric: true })

/** For versions with a channel too: `0.1.18-nightly.20261225.6787` comes before `0.1.18`. */
export function isOlder(version: string, than: string): boolean {
  const [, core = '', channel] = /^([^-]*)-?(.*)$/.exec(version) ?? []
  const [, otherCore = '', otherChannel] = /^([^-]*)-?(.*)$/.exec(than) ?? []
  if (core !== otherCore) return byNumber.compare(core, otherCore) < 0
  if (!channel || !otherChannel) return Boolean(channel)

  return byNumber.compare(channel, otherChannel) < 0
}

export function isAtLeast(version: string, major: number, minor: number): boolean {
  const [foundMajor = 0, foundMinor = 0] = (version.match(/\d+/g) ?? []).map(Number)
  return foundMajor > major || (foundMajor === major && foundMinor >= minor)
}

/** A clone has no release number, and a channel such as `-beta.1` does not count. */
export const isRelease = (version: string) => /^\d+\.\d+\.\d+$/.test(version)

/** Whether another part of Altrove is older or newer. Nothing if they are equal, or if one of the two is not a release. */
export function ageOf(there: string, here = VERSION): 'older' | 'newer' | undefined {
  if (!isRelease(there) || !isRelease(here)) return undefined
  if (isOlder(there, here)) return 'older'

  return isOlder(here, there) ? 'newer' : undefined
}
