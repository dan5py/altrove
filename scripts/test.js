// Runs the unit tests across all CPU cores with the slowest files first and a shared V8 compile cache.
import { once } from 'node:events'
import { globSync, mkdtempSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'

const ROOT = join(import.meta.dirname, '..')

// `node --test` sorts files alphabetically, so large handoff tests start last on 4-core runners.
const SLOWEST = [
  'handoff/test/random.test.ts',
  'handoff/test/sync.test.ts',
  'handoff/test/speed.test.ts',
  'handoff/test/branches.test.ts',
  'handoff/test/snapshots.test.ts',
  'handoff/test/hostile.test.ts',
  'cli/test/finish.test.ts',
  'handoff/test/index-lock.test.ts',
]

function rank(file) {
  const index = SLOWEST.indexOf(file)
  return index < 0 ? SLOWEST.length : index
}

function testFiles() {
  const found = [
    ...globSync('handoff/test/*.test.ts', { cwd: ROOT }),
    ...globSync('cli/test/*.test.ts', { cwd: ROOT }),
  ].toSorted()

  return found.toSorted((left, right) => rank(left) - rank(right)).map((file) => join(ROOT, file))
}

const ownCache = process.env.NODE_COMPILE_CACHE
  ? undefined
  : mkdtempSync(join(tmpdir(), 'altrove-compile-cache-'))

if (ownCache) process.env.NODE_COMPILE_CACHE = ownCache

try {
  const args = process.argv.slice(2)
  const files = args.length ? args.map((file) => resolve(file)) : testFiles()
  const stream = run({ files, concurrency: availableParallelism() })

  let failed = false
  stream.on('test:fail', () => {
    failed = true
  })

  const output = stream.compose(spec)
  output.pipe(process.stdout)
  await once(output, 'end')
  if (failed) process.exitCode = 1
} finally {
  if (ownCache) rmSync(ownCache, { recursive: true, force: true })
}
