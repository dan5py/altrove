import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const MAX_PASSES = 10
const BIN = join(import.meta.dirname, '../node_modules/.bin')

function run(tool, ...args) {
  const result = spawnSync(join(BIN, tool), args, { encoding: 'utf8', maxBuffer: Infinity })
  if (result.error) throw result.error

  return result
}

// The order of the problems changes from one run to the next
function lint(...options) {
  const result = run('oxlint', '--deny-warnings', '--format=unix', ...options)
  return { ...result, stdout: result.stdout.split('\n').toSorted().join('\n').trim() }
}

/**
 * The tools take turns until nothing is left or the same problems are: a line that oxfmt splits needs
 * space around it, and in one pass oxlint skips the fixes that overlap.
 */
function fix() {
  let previous

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    run('oxfmt', '--write')
    lint('--fix')

    const formatted = run('oxfmt', '--write')

    // A file that oxfmt cannot read
    if (formatted.status !== 0) return formatted

    const report = lint()
    const isDone = report.status === 0 || report.stdout === previous
    if (isDone && run('oxfmt', '--check').status === 0) return report

    previous = report.stdout
  }

  return { status: 1, stdout: '', stderr: 'oxlint and oxfmt keep changing the same lines.' }
}

const { status, stdout, stderr } = fix()

if (status !== 0) {
  console.error(`${stdout}${stderr}`.trim())
  process.exitCode = 1
}
