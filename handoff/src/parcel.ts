import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { git } from './git.ts'

/** Git moves more than this better by itself, and nobody notices the extra connection. */
export const LARGEST_ANSWER = 4 * 1024 * 1024

/** An offer goes out at every exchange until the station can take it, for as long as an agent works there. */
export const LARGEST_OFFER = 256 * 1024

function withTempFile<T>(use: (file: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'altrove-parcel-'))
  try {
    return use(join(dir, 'bundle'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * What a repository that has the commit `known` needs to have `ref` too, as text that fits in a message. Nothing if it
 * is larger than that, or if Git cannot make it, as when `known` comes after `ref`: then it has to be pushed or fetched.
 */
export function pack(
  repo: string,
  ref: string,
  known: string,
  largest: number
): string | undefined {
  return withTempFile((file) => {
    const args = ['bundle', 'create', '--quiet', file, ref, `^${known}`]
    if (git(repo, args, { ok: [0, 128] }).code !== 0) return undefined

    return statSync(file).size > largest ? undefined : readFileSync(file, 'base64')
  })
}

/** Brings `from` out of a parcel as the ref `to`. Git checks that nothing is missing, as in any other fetch. */
export function unpack(repo: string, parcel: string, from: string, to: string): void {
  const content = Buffer.from(parcel, 'base64')

  // Git would follow any other file that names a repository, and a station must not choose one of this computer.
  if (!/^# v[23] git bundle\n/.test(content.toString('latin1', 0, 32))) {
    throw new Error('The other side sent something that is not a Git bundle')
  }

  withTempFile((file) => {
    writeFileSync(file, content)
    fetchRefs(repo, file, `+${from}:${to}`)
  })
}

/** What Git accepted in the past and is harmless: the history of a project can have it. */
const OLD_HABITS = [
  'zeroPaddedFilemode',
  'missingEmail',
  'badEmail',
  'missingNameBeforeEmail',
  'missingSpaceBeforeEmail',
  'missingSpaceBeforeDate',
  'badDate',
  'badDateOverflow',
  'zeroPaddedDate',
  'badTimezone',
  'multipleAuthors',
].flatMap((id) => ['-c', `fetch.fsck.${id}=ignore`])

/**
 * Brings refs from a bundle or from the repository of a station. Git checks every object: somebody can have taken over
 * the other side, and names such as `..` or `.git` must stop here.
 */
export function fetchRefs(
  repo: string,
  source: string,
  refs: string,
  options: string[] = []
): void {
  git(repo, [
    // A bundle is a local file, and the user's configuration can forbid to fetch from those.
    '-c',
    'protocol.file.allow=always',
    '-c',
    'fetch.fsckObjects=true',
    // The other side would choose an address for this computer to download from.
    '-c',
    'transfer.bundleURI=false',
    ...OLD_HABITS,
    'fetch',
    '--quiet',
    '--no-tags',
    '--no-write-fetch-head',
    '--no-recurse-submodules',
    ...options,
    source,
    refs,
  ])
}
