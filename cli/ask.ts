// Questions in the terminal. They go to stderr, because stdout is for the result.
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

import { plain } from './layout.ts'

export const isInteractive = () => Boolean(process.stdin.isTTY && process.stderr.isTTY)

export async function askYes(question: string): Promise<boolean> {
  return /^y(es)?$/i.test(await ask(`${plain(question)} [y/N] `, false))
}

/** Does not show what the user types. */
export const askSecret = (question: string) => ask(`${question}: `, true)

async function ask(question: string, isSecret: boolean): Promise<string> {
  // readline writes the question and each letter to the same place.
  const nothing = new Writable({ write: (_chunk, _encoding, done) => done() })

  const lines = createInterface({
    input: process.stdin,
    output: isSecret ? nothing : process.stderr,
    terminal: true,
  })
  if (isSecret) process.stderr.write(question)

  // Without this, Ctrl-C would leave the question open for ever.
  const stop = new AbortController()
  lines.on('SIGINT', () => stop.abort())

  try {
    return (await lines.question(question, { signal: stop.signal })).trim()
  } finally {
    lines.close()
    if (isSecret) process.stderr.write('\n')
  }
}
