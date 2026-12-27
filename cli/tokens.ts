import { homedir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { z } from 'zod'

import { readJson, writeJson } from './json-file.ts'
import { Problem } from './problem.ts'

const STATE = join(homedir(), '.local/state/altrove')
const TOKENS = join(STATE, 'tokens.json')
const ALLOWED = join(STATE, 'registries.json')

const Tokens = z.record(z.string(), z.string())
const Allowed = z.record(z.string(), z.array(z.string()))

// A Mac has the Keychain, and the background sync can read it too. Elsewhere there is no store that every system has
// without a desktop, so a file that only the user can read, as npm does.
const MAC = process.platform === 'darwin'
const ACCOUNT = 'altrove'

/** The sign-in to a registry. `registry` is its address without the protocol, such as `npm.example.com/private`. */
export async function readToken(registry: string): Promise<string | undefined> {
  if (!MAC) return readJson(TOKENS, Tokens, {})[registry]

  const item = ['-a', ACCOUNT, '-s', serviceOf(registry)]
  const found = await execa('security', ['find-generic-password', ...item, '-w'], { reject: false })

  return found.failed ? undefined : found.stdout || undefined
}

export async function saveToken(registry: string, token: string): Promise<void> {
  // The commands below and .npmrc would read other characters as something else.
  if (!/^[\w.~+/=:-]+$/.test(token)) {
    throw new Problem('BAD_TOKEN', `Invalid token for ${registry}`)
  }

  if (!MAC) {
    writeJson(TOKENS, { ...readJson(TOKENS, Tokens, {}), [registry]: token }, 0o600)
    return
  }

  const service = serviceOf(registry)

  // As input, so that the token is in no list of processes.
  const saved = await execa('security', ['-i'], {
    input: `add-generic-password -U -a ${ACCOUNT} -s "${service}" -l "${service}" -w "${token}"\n`,
    reject: false,
  })
  if (saved.failed || (await readToken(registry)) !== token) {
    throw new Problem('KEYCHAIN_FAILED', `Token for ${registry} not saved in the Keychain`)
  }
}

const serviceOf = (registry: string) => `altrove-${registry}`

/** Whether the user agreed that a project can use a token: any project can name any registry. */
export function isAllowed(project: string, registry: string): boolean {
  return (readJson(ALLOWED, Allowed, {})[project] ?? []).includes(registry)
}

export function allow(project: string, registry: string): void {
  const all = readJson(ALLOWED, Allowed, {})
  writeJson(ALLOWED, { ...all, [project]: [...new Set([...(all[project] ?? []), registry])] })
}
