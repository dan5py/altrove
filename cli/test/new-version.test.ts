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
import type { TestContext } from 'node:test'

// The state and the settings are in the home folder, which the modules read when they load. With nothing in PATH, no
// notification reaches the screen of who runs the tests.
const home = mkdtempSync(join(tmpdir(), 'altrove-new-version-'))
process.env.HOME = home
process.env.PATH = home
delete process.env.ALTROVE_CONFIG

const { newVersion, tellOfNewVersion } = await import('../new-version.ts')
const { updateAll } = await import('../update.ts')

const STATE = join(home, '.local/state/altrove')
const SETTINGS = join(home, '.config/altrove')
const DAY_MS = 24 * 60 * 60_000

beforeEach(() => {
  for (const folder of [STATE, SETTINGS]) {
    rmSync(folder, { recursive: true, force: true })
    mkdirSync(folder, { recursive: true })
  }

  // With the menu bar app, a notification is a file. Any folder that exists will do.
  writeFileSync(join(STATE, 'app'), home)
})

after(() => rmSync(home, { recursive: true, force: true }))

/** What npm answers from now on. Without a version it does not answer. */
function npm(t: TestContext) {
  const registry = { latest: undefined as string | undefined, status: 200 }

  const { mock } = t.mock.method(globalThis, 'fetch', async () => {
    if (!registry.latest) throw new TypeError('fetch failed')
    return Response.json({ version: registry.latest }, { status: registry.status })
  })

  return { registry, calls: () => mock.callCount() }
}

function titles(): string[] {
  const folder = join(STATE, 'notices')
  if (!existsSync(folder)) return []

  return readdirSync(folder)
    .toSorted()
    .map(
      (file) => (JSON.parse(readFileSync(join(folder, file), 'utf8')) as { title: string }).title
    )
}

test('asks npm once a day, and notifies once for each version', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })

  const { registry, calls } = npm(t)

  registry.latest = '0.3.0'
  await tellOfNewVersion('0.2.1')
  await tellOfNewVersion('0.2.1')
  assert.equal(calls(), 1)

  t.mock.timers.tick(DAY_MS)
  await tellOfNewVersion('0.2.1')
  assert.equal(calls(), 2)
  assert.deepEqual(titles(), ['Altrove 0.3.0 is available'])

  registry.latest = '0.3.1'
  t.mock.timers.tick(DAY_MS)
  await tellOfNewVersion('0.2.1')
  assert.deepEqual(titles(), ['Altrove 0.3.0 is available', 'Altrove 0.3.1 is available'])

  assert.equal(newVersion('0.2.1'), '0.3.1')
  assert.equal(newVersion('0.3.1'), undefined, 'after the update')
})

test('update says that the package is behind', async (t) => {
  npm(t).registry.latest = '0.3.0'
  await tellOfNewVersion('0.2.1')

  // `ssh` is not in PATH: the node fails, and nothing is updated.
  const nodes = { off: { ssh: 'node-off' } }
  writeFileSync(join(SETTINGS, 'config.json'), JSON.stringify({ nodes }))

  const statesOf = async (here: string) =>
    (await updateAll(here)).map(({ what, state }) => [what, state])

  const others = [
    ['background sync', 'current'],
    ['node off', 'failed'],
  ]
  assert.deepEqual(await statesOf('0.2.1'), [['package', 'behind'], ...others])
  assert.deepEqual(await statesOf('0.3.0'), others)
})

for (const latest of ['0.2.1', '0.2.0', '0.3.0-beta.1']) {
  test(`says nothing to 0.2.1 if npm has ${latest}`, async (t) => {
    const { registry, calls } = npm(t)
    registry.latest = latest
    await tellOfNewVersion('0.2.1')

    assert.equal(calls(), 1)
    assert.deepEqual(titles(), [])
    assert.equal(newVersion('0.2.1'), undefined)
  })
}

test('asks again at the next call if npm did not answer, or answered with an error', async (t) => {
  const { registry } = npm(t)

  await tellOfNewVersion('0.2.1')

  Object.assign(registry, { latest: '0.3.0', status: 503 })
  await tellOfNewVersion('0.2.1')
  assert.equal(newVersion('0.2.1'), undefined)

  registry.status = 200
  await tellOfNewVersion('0.2.1')
  assert.equal(newVersion('0.2.1'), '0.3.0')
})

test('goes on after a last answer that cannot be read', async (t) => {
  npm(t).registry.latest = '0.3.0'
  writeFileSync(join(STATE, 'new-version.json'), '{"checkedAt":')
  assert.equal(newVersion('0.2.1'), undefined)

  await tellOfNewVersion('0.2.1')
  assert.equal(newVersion('0.2.1'), '0.3.0')
})

test('asks and says nothing in a clone, or if the user turned it off', async (t) => {
  const { registry, calls } = npm(t)
  registry.latest = '0.3.0'
  await tellOfNewVersion('0.0.0-development')
  assert.equal(calls(), 0)

  await tellOfNewVersion('0.2.1')
  assert.equal(newVersion('0.0.0-development'), undefined)

  writeFileSync(join(SETTINGS, 'config.json'), JSON.stringify({ updateCheck: false }))
  assert.equal(newVersion('0.2.1'), undefined)

  rmSync(join(STATE, 'new-version.json'))
  await tellOfNewVersion('0.2.1')
  assert.equal(calls(), 1)
})
