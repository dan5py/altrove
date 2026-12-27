import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const lab = {
  name: 'lab-2',
  running: true,
  image: 'app',
  address: 'localhost',
  t3Port: 4321,
  sshPort: 1234,
  cpus: '6',
  memory: '4GiB',
  disk: '40GiB',
  state: 'clean',
}

for (const link of [false, true]) {
  test(`create names the new station ${link ? 'before pairing' : 'even without pairing'}`, (t) => {
    const home = mkdtempSync(join(tmpdir(), 'altrove-create-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))

    const config = join(home, 'config.json')
    writeFileSync(config, JSON.stringify({ nodes: { lab: { ssh: 'node-test' } } }))

    const stub = (name: string, script: string) =>
      writeFileSync(join(home, name), '#!/bin/sh\n' + script, { mode: 0o700 })

    stub(
      'ssh',
      `
      while [ "$1" = -o ]; do shift 2; done
      case "$1 $2" in
        'node-test create lab-2 - - 40 6')
          echo create >> "$HOME/events"
          echo '${JSON.stringify({ ...lab, hostKey: 'test' })}' ;;
        "lab-2 bash -lc "*'t3 environment name '*lab-2*)
          echo name >> "$HOME/events" ;;
        'node-test status')
          echo '{"stations":[${JSON.stringify(lab)}],"images":["app"]}' ;;
        "lab-2 bash -lc "*'t3 auth pairing create '*)
          echo pair >> "$HOME/events"
          echo '{"pairUrl":"http://localhost:4321/pair","credential":"test-only"}' ;;
        *) exit 99 ;;
      esac`
    )

    for (const program of ['open', 'xdg-open']) stub(program, 'echo open >> "$HOME/events"')

    const cli = resolve(import.meta.dirname, '../main.ts')

    const args = ['create', 'lab-2', '--disk', '40', '--cpus', '6', ...(link ? [] : ['--no-link'])]

    const result = spawnSync(process.execPath, [cli, ...args, '--json'], {
      cwd: home,
      env: { HOME: home, PATH: home, ALTROVE_CONFIG: config },
      encoding: 'utf8',
      timeout: 10_000,
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).station, 'lab-2')
    assert.equal(JSON.parse(result.stdout).disk, '40GiB')
    assert.doesNotMatch(result.stdout, /test-only/)
    assert.match(readFileSync(join(home, '.ssh/config.d/16-altrove.conf'), 'utf8'), /^Host lab-2$/m)
    assert.equal(
      readFileSync(join(home, 'events'), 'utf8'),
      link ? 'create\nname\npair\nopen\n' : 'create\nname\n'
    )
  })
}

test('a new station is like the last of its group, on the same node', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'altrove-create-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const nodes = { one: { ssh: 'node-one' }, two: { ssh: 'node-two' } }
  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes }))

  const older = { ...lab, name: 'lab-1', memory: '2GiB' }
  const last = { ...lab, name: 'lab-10', memory: '12GiB', disk: '80GiB', cpus: '0-3' }

  const script = `#!/bin/sh
    case "$*" in
      'node-one status') echo '${JSON.stringify({ stations: [older], images: [] })}' ;;
      'node-two status') echo '${JSON.stringify({ stations: [last], images: [] })}' ;;
      # Cores that are not a number cannot be asked for again.
      'node-two create lab-11 - 12 80') echo '${JSON.stringify({ ...lab, name: 'lab-11', hostKey: 'a' })}' ;;
      *'t3 environment name'*) ;;
      *) echo "unexpected: $*" >&2; exit 99 ;;
    esac`
  writeFileSync(join(home, 'ssh'), script, { mode: 0o700 })

  const cli = resolve(import.meta.dirname, '../main.ts')

  const result = spawnSync(process.execPath, [cli, 'create', 'lab-11', '--no-link', '--json'], {
    cwd: home,
    env: { HOME: home, PATH: home, ALTROVE_CONFIG: join(home, 'config.json') },
    encoding: 'utf8',
    timeout: 10_000,
  })

  assert.equal(result.status, 0, result.stdout)
})
