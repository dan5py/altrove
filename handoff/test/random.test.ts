import assert from 'node:assert/strict'
import { test } from 'node:test'

import { read, run, settle, sync, world, write } from './setup.ts'
import type { World } from './setup.ts'

/** What he does to a file in conflict: his lines, after the ones that only the station has. */
function keepBothVersions({ mac, station }: World, name: string): void {
  const mine = read(mac, name).split('\n')
  const theirs = read(station, name).split('\n')
  const missing = theirs.filter((text) => text.startsWith('token-') && !mine.includes(text))
  write(mac, name, [...missing, ...mine].join('\n'))
}

test('random edits on both sides never lose a line', (t) => {
  const seed = Number(process.env.SEED ?? Date.now() % 100000)
  t.diagnostic(`SEED=${seed}`)

  let state = seed

  const random = (max: number) => (
    (state = (state * 1103515245 + 12345) % 2147483648),
    Math.floor((state / 2147483648) * max)
  )

  const here = world(t)
  const written: string[] = []
  const counts: Record<string, number> = {}

  // Sometimes a turn starts between reading the station and writing to it.
  here.busy = () => random(6) === 0

  for (let step = 0; step < 150; step++) {
    const repo = random(2) ? here.mac : here.station
    const file = ['a.txt', 'b.txt'][random(2)]!
    const action = random(10)
    if (action < 5) {
      const lines = read(repo, file).split('\n')
      const token = `token-${step}`
      lines.splice(random(lines.length), 0, token)
      write(repo, file, lines.join('\n'))
      written.push(token)
    } else if (action < 6) run(repo, 'add', '-A')
    else if (action < 7) run(repo, 'commit', '-q', '--allow-empty', '-am', `step ${step}`)
    else {
      const result = sync(here.pair)
      counts[result.state] = (counts[result.state] ?? 0) + 1

      if (result.state === 'conflict') {
        keepBothVersions(here, 'a.txt')
        keepBothVersions(here, 'b.txt')
        assert.notEqual(settle(here.pair, result.theirs).state, 'conflict')
      }

      const texts = ['a.txt', 'b.txt'].flatMap((name) => [
        read(here.mac, name),
        read(here.station, name),
      ])

      const lines = new Set(texts.flatMap((text) => text.split('\n')))
      const lost = written.filter((token) => !lines.has(token))
      assert.deepEqual(lost, [], `lost at step ${step}`)
    }
  }

  t.diagnostic(JSON.stringify(counts))
})
