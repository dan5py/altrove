import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, extname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { execa } from 'execa'
import { z } from 'zod'

import { readJson, writeJson } from './json-file.ts'
import { Problem } from './problem.ts'
import { codeRevision } from './revision.ts'

// `watch.ts` runs while the user is logged in: with launchd on a Mac, with systemd on Linux.
const MAC = process.platform === 'darwin'
const LABEL = 'altrove.sync'
const UNIT = 'altrove.service'
const TARGET = `gui/${process.getuid?.()}`

/** TypeScript in the repository, JavaScript in the package. */
const PROGRAM = join(import.meta.dirname, `watch${extname(import.meta.filename)}`)

const FILE = MAC
  ? join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`)
  : join(homedir(), '.config/systemd/user', UNIT)

const LOG = MAC
  ? join(homedir(), 'Library/Logs', `${LABEL}.log`)
  : join(homedir(), '.local/state/altrove/watch.log')

/** Starts the exchange in the background, now and at every login. Gives the file of its log. */
export async function installService(): Promise<string> {
  mkdirSync(dirname(FILE), { recursive: true })
  mkdirSync(dirname(LOG), { recursive: true })
  writeFileSync(FILE, MAC ? plist() : unit())
  await startService()

  return LOG
}

/**
 * Starts the installed service again. Unlike `installService` it keeps the Node that was chosen then, because the one
 * that runs this can have a path that does not last.
 */
export async function startService(): Promise<void> {
  if (!existsSync(FILE)) {
    throw new Problem('NO_SERVICE', 'Background sync not installed', ['service install'])
  }

  const started = await (MAC ? startWithLaunchd() : startWithSystemd())
  if (!started.ok) {
    throw new Problem('SERVICE_FAILED', `Cannot start background sync: ${started.out}`)
  }
}

export async function removeService(): Promise<void> {
  if (MAC) await call('launchctl', 'bootout', `${TARGET}/${LABEL}`)
  else await call('systemctl', '--user', 'disable', '--now', UNIT)

  const isStopped = await soon(async () => !(await serviceRunning()))
  if (!isStopped) throw new Problem('SERVICE_FAILED', 'Background sync did not stop')

  rmSync(FILE, { force: true })
}

export async function serviceRunning(): Promise<boolean> {
  if (!MAC) return (await call('systemctl', '--user', 'is-active', UNIT)).ok

  return /state = running/.test((await call('launchctl', 'print', `${TARGET}/${LABEL}`)).out)
}

const STATE = join(homedir(), '.local/state/altrove/service.json')
const State = z.object({ revision: z.string() })

/** For the service when it starts: it goes on with the code that was there at that moment. */
export function noteRevision(): void {
  writeJson(STATE, { revision: codeRevision() })
}

/**
 * Whether the code has changed since the service started. Also if it is installed and does not run: an update of this
 * package can have moved the files that it starts from.
 */
export async function isServiceBehind(): Promise<boolean> {
  if (!(await serviceRunning())) return existsSync(FILE)

  return readJson(STATE, State, { revision: '' }).revision !== codeRevision()
}

/** The last lines of the log. */
export function lastExchanges(): string[] {
  return existsSync(LOG) ? readFileSync(LOG, 'utf8').trimEnd().split('\n').slice(-15) : []
}

interface Call {
  ok: boolean
  out: string
}

async function call(program: string, ...args: string[]): Promise<Call> {
  const result = await execa(program, args, { reject: false, all: true })
  return { ok: !result.failed, out: result.all?.trim() || (result.shortMessage ?? '') }
}

/** Tries for five seconds. */
async function soon(isDone: () => Promise<boolean>): Promise<boolean> {
  for (let tries = 0; tries < 20; tries++) {
    if (await isDone()) return true
    await sleep(250)
  }

  return isDone()
}

async function startWithLaunchd(): Promise<Call> {
  await call('launchctl', 'bootout', `${TARGET}/${LABEL}`)

  // The old one takes a moment to go away, and until then a new one is refused.
  let started: Call = { ok: false, out: '' }
  await soon(async () => {
    started = await call('launchctl', 'bootstrap', TARGET, FILE)
    return started.ok
  })

  return started
}

async function startWithSystemd(): Promise<Call> {
  const steps = [['daemon-reload'], ['enable', UNIT], ['restart', UNIT]]
  for (const step of steps) {
    const done = await call('systemctl', '--user', ...step)
    if (!done.ok) return done
  }

  return { ok: true, out: '' }
}

const PATHS = (process.env.PATH ?? '').split(delimiter)

function isThisNode(file: string): boolean {
  return existsSync(file) && realpathSync(file) === realpathSync(process.execPath)
}

/**
 * The name under which this Node is in PATH, if there is one: with Homebrew and mise it outlives an update, while the
 * real path has the version in it. The folder that fnm puts in PATH lasts as long as the terminal.
 */
function lastingNode(): string {
  const names = PATHS.filter((folder) => !folder.includes('fnm_multishells')).map((folder) =>
    join(folder, 'node')
  )

  return names.find(isThisNode) ?? process.execPath
}

/** The folder of Git comes first: a service starts with a bare PATH. */
function pathForService(): string {
  const git = PATHS.find((folder) => existsSync(join(folder, 'git')))
  return [git, '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(delimiter)
}

const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

function plist(): string {
  const program = [lastingNode(), PROGRAM].map((arg) => `<string>${xml(arg)}</string>`).join('')

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${program}</array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(pathForService())}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict>
</plist>
`
}

function unit(): string {
  return `[Unit]
Description=Sync work with the stations

[Service]
ExecStart="${lastingNode()}" "${PROGRAM}"
Environment="PATH=${pathForService()}"
Restart=always
RestartSec=5
StandardOutput=append:${LOG}
StandardError=append:${LOG}

[Install]
WantedBy=default.target
`
}
