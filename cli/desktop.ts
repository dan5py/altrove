// What the background service shows to the user.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { z } from 'zod'

const STATE = join(homedir(), '.local/state/altrove')
const NOTICES = join(STATE, 'notices')

/**
 * A desktop notification, for what cannot wait until he looks at the log. With the app, a click opens `folder`, or T3
 * Code without one. The app replaces the last notification about the same `subject`, usually a station.
 */
export function notify(subject: string, title: string, text: string, folder?: string): void {
  const app = installedApp()

  if (app) {
    notifyWithApp(app, { station: subject, title, text, folder })
    return
  }

  const script = [
    'on run argv',
    'display notification (item 2 of argv) with title (item 1 of argv)',
    'end run',
  ]

  const [program, args] =
    process.platform === 'darwin' ? ['osascript', statements(script)] : ['notify-send', ['--']]

  // Without a desktop there is nobody to tell.
  execa(program, [...args, title, text]).catch(() => {})
}

/**
 * The app of `mac/`, if this Mac has it. It writes where it is each time it starts, except the one of 0.1.0, which is
 * always in `~/Applications`.
 */
function installedApp(): string | undefined {
  const file = join(STATE, 'app')
  const places = existsSync(file) ? [readFileSync(file, 'utf8')] : []

  return [...places, join(homedir(), 'Applications/Altrove.app')].find((app) => existsSync(app))
}

/** The app looks in this folder, and takes the files away. */
function notifyWithApp(
  app: string,
  notice: { station: string; title: string; text: string; folder: string | undefined }
): void {
  mkdirSync(NOTICES, { recursive: true })

  // With its final name only when it is whole.
  const file = join(NOTICES, `${Date.now()}-${randomUUID()}`)
  writeFileSync(file, JSON.stringify(notice), { mode: 0o600 })
  renameSync(file, `${file}.json`)

  // Does nothing if it runs already.
  execa('open', ['-g', app]).catch(() => {})
}

export interface BranchQuestion {
  station: string
  folder: string
  /** Where a new branch starts, and the others it can start from. */
  base: string
  bases: string[]
  /** Those that exist already. */
  branches: string[]
  /** The group of stations that the answer ties the project to, if this is its first job. */
  group: string | undefined
  /** The answer of before, and what was wrong with it. */
  refused?: BranchAnswer & { why: string }
}

const BranchAnswer = z.object({
  branch: z.string(),
  /** Where it starts, if the user could choose and the branch is new. */
  base: z.string().optional(),
})

export type BranchAnswer = z.output<typeof BranchAnswer>

/** Asks for the branch of a job. Gives undefined if the user cancels, or when `signal` closes the window. Only on a Mac. */
export async function askBranch(
  question: BranchQuestion,
  signal: AbortSignal
): Promise<BranchAnswer | undefined> {
  const app = installedApp()
  if (!app) return askWithDialog(question, signal)

  // Not the app that is in the menu bar, but one more, which lasts as long as its window.
  const program = join(app, 'Contents/MacOS/Altrove')

  const { stdout } = await execa(program, {
    env: { ALTROVE_ASK_BRANCH: JSON.stringify(question) },
    cancelSignal: signal,
    reject: false,
  })

  return stdout ? BranchAnswer.parse(JSON.parse(stdout)) : undefined
}

async function askWithDialog(
  { station, folder, group, refused }: BranchQuestion,
  signal: AbortSignal
): Promise<BranchAnswer | undefined> {
  const warning = group
    ? `\n\nFirst job: ties the project to the ${group} stations.\nCancel if not requested in T3 Code.`
    : ''

  const problem = refused ? `${refused.why}\n\n` : ''
  const text = `${problem}Start a job on ${station} for\n${folder}${warning}\n\nBranch:`

  const script = [
    'on run argv',
    'tell me to activate',
    // By default a window can be closed after two minutes, as if the user had cancelled.
    'with timeout of 86400 seconds',
    'set answer to display dialog (item 1 of argv) with title "Altrove" default answer (item 2 of argv) buttons {"Cancel", "Start Job"} default button 2 cancel button 1',
    'end timeout',
    'return text returned of answer',
    'end run',
  ]

  const { failed, stdout } = await execa(
    'osascript',
    [...statements(script), text, refused?.branch ?? ''],
    { cancelSignal: signal, reject: false }
  )

  return failed ? undefined : { branch: stdout.trim() }
}

const statements = (script: string[]) => script.flatMap((statement) => ['-e', statement])
