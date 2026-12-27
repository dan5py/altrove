import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const station = {
  name: 'lab-1',
  running: true,
  image: 'station-base',
  address: '10.0.0.1',
  t3Port: 4321,
  sshPort: 1234,
  state: 'clean',
}

/**
 * A free station asks for a job, as when the user adds the project to it in T3 Code. The node refuses to empty it, so the
 * job does not start. Gives what T3 is told there, and what this computer has shown, on its own or with the app of `mac/`.
 * `last` is what it shows at the end.
 */
async function ask(
  t: TestContext,
  url: string,
  {
    app: installed = '',
    isWritten = true,
    last,
  }: { app?: string; isWritten?: boolean; last?: RegExp } = {}
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'altrove-ask-')))
  const app = join(home, 'app')
  const git = (...words: string[]) => execFileSync('git', ['-C', app, ...words])
  mkdirSync(app)
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
  git('clone', '-q', '--bare', '.', join(home, 'server/me/app.git'))
  git('config', `url.${home}/server/.insteadOf`, 'https://example.com/')
  git('remote', 'add', 'origin', 'https://example.com/me/app.git')
  git('fetch', '-q', 'origin')
  git('remote', 'set-head', 'origin', 'main')

  mkdirSync(join(home, '.t3/userdata'), { recursive: true })

  using database = new DatabaseSync(join(home, '.t3/userdata/statev2.sqlite'))

  database.exec(
    'create table projection_projects (workspace_root, title, updated_at, deleted_at, archived_at)'
  )

  database
    .prepare('insert into projection_projects values (?, ?, ?, null, null)')
    .run(app, 'App', '1')

  const stub = (name: string, script: string) =>
    writeFileSync(join(home, 'bin', name), `#!/bin/bash\n${script}`, { mode: 0o700 })

  const request = JSON.stringify({ url, folder: '/home/ubuntu/app', pid: 1, listener: 7 })

  mkdirSync(join(home, 'bin'))

  stub(
    'ssh',
    `while [ "$1" = -o ]; do shift 2; done
    case "$*" in
      'gate status') echo '${JSON.stringify({ stations: [station], images: ['station-base'] })}' ;;
      'gate reset '*) echo '{"error":"Unsaved work"}'; exit 1 ;;
      *'listener LISTENER'*) [ ! -e '${home}/asked' ] || exec sleep 60; touch '${home}/asked'; echo '${request}'; cat >/dev/null ;;
      *) echo "$*" >> '${home}/told'; echo emptied ;;
    esac`
  )

  mkdirSync(join(home, '.ssh/config.d'), { recursive: true })

  writeFileSync(
    join(home, '.ssh/config.d/16-altrove.conf'),
    'Host lab-1\n  # On node gate\n  HostName 10.0.0.1\n  Port 1234\n'
  )

  // The window for the branch, and the notifications.
  for (const name of ['osascript', 'notify-send']) {
    stub(name, `echo "$*" >> '${home}/shown'; [[ "$*" != *'display dialog'* ]] || echo feat/one`)
  }

  if (installed) {
    const program = join(home, installed, 'Contents/MacOS')
    mkdirSync(program, { recursive: true })
    mkdirSync(join(home, '.local/state/altrove'), { recursive: true })
    if (isWritten) writeFileSync(join(home, '.local/state/altrove/app'), join(home, installed))
    stub('open', `echo "open $*" >> '${home}/shown'`)

    writeFileSync(
      join(program, 'Altrove'),
      `#!/bin/bash\necho "asked by the app" >> '${home}/shown'; echo '{"branch":"feat/one"}'`,
      { mode: 0o700 }
    )
  }

  writeFileSync(join(home, 'config.json'), JSON.stringify({ nodes: { one: { ssh: 'gate' } } }))

  const program = spawn(process.execPath, [resolve(import.meta.dirname, '../clones.ts')], {
    env: {
      HOME: home,
      PATH: [join(home, 'bin'), process.env.PATH].join(delimiter),
      ALTROVE_CONFIG: join(home, 'config.json'),
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })

  t.after(() => {
    program.kill('SIGKILL')
    rmSync(home, { recursive: true, force: true })
  })

  const read = (name: string) =>
    existsSync(join(home, name)) ? readFileSync(join(home, name), 'utf8') : ''

  const until = async (isDone: () => boolean) => {
    for (let tries = 0; tries < 600 && !isDone(); tries++) await sleep(50)
  }

  await until(() => read('told') !== '')

  // What it shows comes after the answer. If nothing should come, there is only time to go by.
  if (last) await until(() => last.test(read('shown')))
  else await sleep(500)

  return { told: read('told'), shown: read('shown') }
}

describe('ask', { concurrency: true }, () => {
  test('a job that T3 Code asked for says why it did not start', async (t) => {
    const { told, shown } = await ask(t, 'https://example.com/me/app.git', {
      last: /Could not start the job/,
    })
    assert.match(shown, /Start a job on lab-1/)
    assert.match(told, /Altrove: Unsaved work/)
    assert.match(shown, /Could not start the job/)
  })

  test('the app asks and notifies, wherever the user keeps it', async (t) => {
    const { shown } = await ask(t, 'https://example.com/me/app.git', {
      app: 'Moved/Altrove.app',
      last: /open -g/,
    })
    assert.match(shown, /^asked by the app\nopen -g .*Moved\/Altrove\.app\n$/)
  })

  test('the app of 0.1.0, which does not write where it is, still asks', async (t) => {
    const { shown } = await ask(t, 'https://example.com/me/app.git', {
      app: 'Applications/Altrove.app',
      isWritten: false,
      last: /open -g/,
    })

    assert.match(shown, /^asked by the app\nopen -g .*\/Applications\/Altrove\.app\n$/)
  })

  test('a station that asks for a project that is not here shows nothing', async (t) => {
    const { told, shown } = await ask(t, 'https://example.com/other/app.git')
    assert.match(told, /No local T3 Code project/)
    assert.equal(shown, '')
  })
})
