import { globSync, lstatSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const antigravityHooks = join(homedir(), '.gemini/config/hooks.json')

/** T3 runs Antigravity with a private home that leaves the user's hooks out. It appears at the first sign-in. */
export function linkAntigravity(): void {
  for (const folder of globSync(join(homedir(), '.t3/userdata/providers/antigravity/*/config'))) {
    const link = join(folder, 'hooks.json')
    if (!lstatSync(link, { throwIfNoEntry: false })) symlinkSync(antigravityHooks, link)
  }
}
