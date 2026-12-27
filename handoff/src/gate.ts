import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'

/** What the Mac last said about itself: at every exchange, and as soon as he saves a file. */
export interface MacState {
  at: number
  /** The Mac has edits that have not reached the station. */
  unsent: boolean
  /** Since when, without a break. It names what has not arrived. */
  since: number
}

const CONNECTED_MS = 15_000
const WAITING_MS = 40_000

/** Enough for the exchange that carries an edit just saved. */
const ONE_EXCHANGE_MS = 6_000

// One folder per job, named after the job's folder on the station, which can hold several repositories.
const root = () => process.env.ALTROVE_STATE ?? join(homedir(), '.local/state/altrove')

/** Where the state of a job is, created if it is not there. */
export function stateFolder(workspace: string): string {
  const real = realpathSync(workspace)
  const folder = join(root(), createHash('sha256').update(real).digest('hex').slice(0, 16))
  if (!existsSync(folder)) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'workspace'), real)
  }

  return folder
}

function path(workspace: string, file: 'mac' | 'waiting' | 'working' | 'refused' | 'workspace') {
  return join(stateFolder(workspace), file)
}

export const inTurn = (workspace: string) => existsSync(path(workspace, 'working'))

/** The job that a folder belongs to, if any. */
export function workspaceOf(folder: string): string | undefined {
  if (!existsSync(folder) || !existsSync(root())) return undefined

  const real = realpathSync(folder)

  return readdirSync(root())
    .map((name) => join(root(), name, 'workspace'))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, 'utf8'))
    .toSorted((a, b) => b.length - a.length)
    .find((workspace) => real === workspace || real.startsWith(workspace + sep))
}

function write(file: string, text: string): void {
  // Two threads can start at the same moment.
  writeFileSync(`${file}.${process.pid}`, text)
  renameSync(`${file}.${process.pid}`, file)
}

export function heardFromMac(workspace: string, unsent: boolean, now = Date.now()): void {
  const before = readMac(workspace)
  write(
    path(workspace, 'mac'),
    JSON.stringify({
      at: now,
      unsent,
      since: before?.unsent ? before.since : now,
    } satisfies MacState)
  )
}

export function readMac(workspace: string): MacState | undefined {
  const file = path(workspace, 'mac')
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as MacState) : undefined
}

/** A turn is held before its first step, so the folder is free even if T3 already shows the thread as active. */
export function isTurnWaiting(workspace: string): boolean {
  const file = path(workspace, 'waiting')
  return existsSync(file) && Date.now() - Number(readFileSync(file, 'utf8')) < WAITING_MS
}

export type Gate = { open: true } | { open: false; reason: string }

/**
 * Holds a new turn until the Mac's version is here. With the Mac away the turn goes on, unless the Mac had
 * already announced edits that never arrived. Sending the message a second time goes on without them.
 */
export async function beforeTurn(
  workspace: string,
  options = { patienceMs: 20_000, pollMs: 200 }
): Promise<Gate> {
  // A message sent while the agent works must not stop it, and must not let an exchange in.
  if (inTurn(workspace)) return { open: true }

  const start = Date.now()
  let mac = readMac(workspace)
  const refused = path(workspace, 'refused')

  const alreadySaid = () =>
    existsSync(refused) && readFileSync(refused, 'utf8') === String(mac?.since)
  if (mac?.unsent) {
    write(path(workspace, 'waiting'), String(start))

    const patience = alreadySaid()
      ? Math.min(ONE_EXCHANGE_MS, options.patienceMs)
      : options.patienceMs

    while (mac.unsent && Date.now() - mac.at < CONNECTED_MS && Date.now() - start < patience) {
      await new Promise((done) => setTimeout(done, options.pollMs))
      mac = readMac(workspace)!
    }
  }

  if (mac?.unsent && !alreadySaid()) {
    write(refused, String(mac.since))
    rmSync(path(workspace, 'waiting'), { force: true })

    return {
      open: false,
      reason:
        "The user's computer has edits that have not arrived here. Open it, or repeat the request to go on without them.",
    }
  }

  return { open: true }
}

/** Call it holding the folder's lock, so no exchange is halfway when the turn starts. */
export function turnStarts(workspace: string): void {
  write(path(workspace, 'working'), String(Date.now()))
  rmSync(path(workspace, 'waiting'), { force: true })
}

export function turnEnds(workspace: string): void {
  rmSync(path(workspace, 'working'), { force: true })
}
