import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'

// The modules read the home folder when they load. With only a false `ssh` in PATH, no notification reaches the screen.
const home = mkdtempSync(join(tmpdir(), 'altrove-silence-'))
process.env.HOME = home
process.env.PATH = home
process.env.ALTROVE_CONFIG = join(home, 'config.json')

const { followSilence } = await import('../silence.ts')

const STATE = join(home, '.local/state/altrove')
const NOTICES = join(STATE, 'notices')
const MINUTE = 60_000

const station = {
  name: 'lab-1',
  running: true,
  image: 'station-base',
  address: 'localhost',
  t3Port: 4321,
  sshPort: 1234,
  state: 'used',
}

beforeEach(() => {
  rmSync(STATE, { recursive: true, force: true })
  mkdirSync(STATE, { recursive: true })

  // With the menu bar app, a notification is a file. Any folder that exists will do.
  writeFileSync(join(STATE, 'app'), home)
  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes: { lab: { ssh: 'gate' } } }))
})

after(() => rmSync(home, { recursive: true, force: true }))

/** What the node says from now on. Without a station it does not answer. */
function node(answer?: { running: boolean; outOfMemory?: boolean }): void {
  const status = JSON.stringify({ stations: [{ ...station, ...answer }], images: [] })
  const script = answer ? `echo '${status}'` : 'exit 255'
  writeFileSync(join(home, 'ssh'), `#!/bin/sh\n${script}\n`, { mode: 0o700 })
}

function titles(): string[] {
  if (!existsSync(NOTICES)) return []

  return readdirSync(NOTICES).map(
    (file) => JSON.parse(readFileSync(join(NOTICES, file), 'utf8')).title
  )
}

/** Checks every minute, from one minute to another. */
async function check(
  follow: ReturnType<typeof followSilence>,
  isUnreachable: boolean,
  from: number,
  to: number
): Promise<void> {
  for (let minute = from; minute <= to; minute++) await follow(isUnreachable, minute * MINUTE)
}

test('a station that is off is told once, and again the next time', async () => {
  node({ running: false })

  const follow = followSilence('lab-1')

  await check(follow, true, 10, 11)
  assert.deepEqual(titles(), [])

  await check(follow, true, 12, 20)
  assert.deepEqual(titles(), ['lab-1 is off'])

  await check(follow, false, 21, 21)
  await check(follow, true, 22, 30)
  assert.equal(titles().length, 2)
})

test('a station that is on but stuck is told too', async () => {
  node({ running: true })
  await check(followSilence('lab-1'), true, 10, 12)
  assert.deepEqual(titles(), ['lab-1 does not answer'])
})

test('a station that is out of memory is told as such', async () => {
  node({ running: true, outOfMemory: true })
  await check(followSilence('lab-1'), true, 10, 12)
  assert.deepEqual(titles(), ['lab-1 is out of memory'])
})

test('with the node silent too nothing is told, until it answers', async () => {
  node()

  const follow = followSilence('lab-1')
  await check(follow, true, 10, 15)
  assert.deepEqual(titles(), [])

  node({ running: false })
  await check(follow, true, 16, 20)
  assert.deepEqual(titles(), ['lab-1 is off'])
})

test('the time that the computer was asleep does not count', async () => {
  node({ running: true })

  const follow = followSilence('lab-1')
  await check(follow, true, 10, 10)
  await check(follow, true, 100, 101)
  assert.deepEqual(titles(), [])
})
