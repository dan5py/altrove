// How results look in a terminal. What ends up in the data for programs must stay without colors.
import { styleText } from 'node:util'

import { printable } from '../handoff/src/station.ts'

/** A label of one or two words, and its value. Without a value the line is left out. */
export type Fact = [label: string, value: string | string[] | undefined]

/** What happened, then the facts in two columns. A value with several lines stays in its column. */
export function report(title: string, facts: Fact[]): string {
  const shown = facts.map(([label, value]) => ({ label, lines: [value ?? []].flat().map(plain) }))
  const width = widest(shown.filter(({ lines }) => lines.length).map(({ label }) => label))

  const rows = shown.flatMap(({ label, lines }) =>
    lines.map((text, i) => `  ${(i ? '' : label).padEnd(width)}  ${text}`)
  )

  return [title, ...(rows.length ? ['', ...rows] : [])].join('\n')
}

/** Without what a terminal would obey: file names and errors can come from a station. */
export const plain = printable

/** The same for a terminal, with the first line in bold. */
export function show(title: string, facts: Fact[] = []): string {
  return report(styleText('bold', title), facts)
}

/** Columns as wide as their longest cell. */
export function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((_, i) => widest([headers, ...rows].map((row) => plain(row[i]!))))

  const [first, ...others] = [headers, ...rows].map((row) =>
    row
      .map((cell, i) => plain(cell).padEnd(widths[i]!))
      .join('  ')
      .trimEnd()
  )

  return [styleText('dim', first!), ...others].join('\n')
}

const widest = (texts: string[]) => Math.max(0, ...texts.map((text) => text.length))

/** How long ago, in the two largest units: `5m`, `3h 12m`, `2d 4h`. */
export function elapsed(since: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 60_000))
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days) return `${days}d ${hours % 24}h`

  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}

/** `1 commit`, `2 commits`. */
export const count = (many: number, one: string) => `${many} ${one}${many === 1 ? '' : 's'}`

/** The commands that can follow. Agents run them, so one that throws work away does not belong here. */
export function next(commands: { command: string; description?: string }[]) {
  return commands.length ? { cta: { description: 'Next:', commands } } : {}
}
