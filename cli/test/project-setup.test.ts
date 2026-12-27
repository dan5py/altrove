import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, beforeEach, test } from 'node:test'

// The home folder and the programs are read when the modules load. `ssh` runs the command here, with the home of a
// station, and `security` is a Keychain in a folder.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'altrove-setup-')))
const station = join(home, 'station')
const bin = join(home, 'bin')
process.env.HOME = home
process.env.PATH = [bin, process.env.PATH].join(delimiter)
process.env.ALTROVE_CONFIG = join(home, 'config.json')

const { pin, projectAt } = await import('../project.ts')
const { npmrcFor } = await import('../registries.ts')
const { allow, saveToken } = await import('../tokens.ts')
const { prepareStation } = await import('../prepare-station.ts')
const { ensureImage } = await import('../images.ts')
const { nodeRevision } = await import('../revision.ts')

after(() => rmSync(home, { recursive: true, force: true }))

beforeEach(() => {
  for (const folder of ['station', 'code', '.local', '.config', 'orders', 'keychain']) {
    rmSync(join(home, folder), { recursive: true, force: true })
  }

  mkdirSync(station)
})

function write(file: string, content: string | object, mode = 0o600): string {
  const path = join(home, file)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), { mode })

  return path
}

write(
  'bin/ssh',
  `#!/bin/bash
  if [[ "$1 $2" = 'gate image '* ]]; then
    mkdir -p '${home}/orders'; echo "\${2#image }" >> '${home}/orders/list'; tar -xf - -C '${home}/orders'
    echo null; exit
  fi
  while [ "$1" = -o ]; do shift 2; done
  shift; HOME='${station}' exec bash -c "$*"`,
  0o700
)

write(
  'bin/security',
  `#!/bin/bash
  mkdir -p '${home}/keychain'
  if [ "$1" = -i ]; then
    read -r line; name=$(sed 's/.* -s "\\([^"]*\\)".*/\\1/' <<<"$line" | tr / _)
    sed 's/.* -w "\\([^"]*\\)".*/\\1/' <<<"$line" > "${home}/keychain/$name"
  else cat "${home}/keychain/$(tr / _ <<<"$5")" 2>/dev/null; fi`,
  0o700
)

write('config.json', { nodes: { one: { ssh: 'gate' } } })

/** A repository with these files committed. */
function repository(name: string, files: Record<string, string | object>): string {
  for (const [file, content] of Object.entries(files)) write(`code/${name}/${file}`, content)

  const folder = join(home, 'code', name)
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, ...args])
  git('init', '-q')
  git('add', '.')
  commit(folder)

  return folder
}

function commit(folder: string): void {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
  execFileSync('git', ['-C', folder, ...identity, 'commit', '-qam', 'change'])
}

const registries = {
  '@acme': 'https://npm.example.com/private/',
  '@tools': 'https://npm.example.com/private',
}

test('a folder of repositories takes the setup from one of them', () => {
  const tool = repository('app/tool', {
    '.altrove.json': { image: './station/', registries, rules: 'rules.md' },
  })

  repository('app/web', { 'index.js': '' })
  write('code/app/.altrove.json', { from: 'tool', repos: { web: {}, tool: {} } })

  const expected = { folder: tool, image: { recipe: 'station' }, registries, rules: 'rules.md' }
  assert.deepEqual(projectAt(join(home, 'code/app/web')).setup, expected)
  assert.deepEqual(projectAt(join(home, 'code/app')).setup, expected)
})

test('two repositories cannot have the same folder on a station', () => {
  repository('app/my app', { 'index.js': '' })
  repository('app/my-app', { 'index.js': '' })
  write('code/app/.altrove.json', { repos: { 'my app': {}, 'my-app': {} } })

  assert.throws(() => projectAt(join(home, 'code/app')), { code: 'BAD_FILE' })
})

test('a project cannot name files outside its folder, or registries without encryption', () => {
  const wrong = [
    { image: '../other' },
    { image: '/etc' },
    { image: 'a/../../b' },
    { image: { recipe: 'station', memory: '8; id' } },
    { rules: '../../.ssh/id_ed25519' },
    { from: '../other' },
    { registries: { '@acme': 'http://npm.example.com' } },
    { registries: { '@a\nb': 'https://npm.example.com' } },
    { registries: { '@acme': 'https://npm.example.com/"\ndelete-keychain "' } },
    { registries: { '@acme': 'https://npm.example.com/${HOME}' } },
  ]

  for (const file of wrong) {
    rmSync(join(home, 'code'), { recursive: true, force: true })

    const folder = repository('app', { '.altrove.json': file })
    assert.throws(() => projectAt(folder), { code: 'BAD_FILE' }, JSON.stringify(file))
  }
})

test('a project cannot send other folders of this computer to a station', () => {
  const other = repository('private', {
    'secret.txt': 'mine',
    '.altrove.json': { rules: 'secret.txt' },
  })

  const folder = repository('app', { 'index.js': '' })

  for (const name of ['../private', '..', '.', 'a/../../private', other]) {
    write('code/app/.altrove.json', { repos: { [name]: {} } })
    assert.throws(() => projectAt(folder), { code: 'BAD_FILE' }, name)
  }

  symlinkSync(other, join(folder, 'link'))

  for (const file of [{ repos: { link: {} } }, { repos: {}, from: 'link' }]) {
    write('code/app/.altrove.json', file)
    assert.throws(() => projectAt(folder), { code: 'BAD_FILE', message: /is a link/ })
  }
})

test('the setup is said in one place, which is a repository', () => {
  repository('app/tool', { '.altrove.json': { rules: 'rules.md' } })
  write('code/app/.altrove.json', { from: 'tool', rules: 'mine.md', repos: { tool: {} } })
  assert.throws(() => projectAt(join(home, 'code/app')), { code: 'BAD_FILE', message: /"from"/ })

  write('code/app/.altrove.json', { rules: 'mine.md', repos: { tool: {} } })
  assert.throws(() => projectAt(join(home, 'code/app')), { code: 'BAD_FILE', message: /Git repo/ })
})

test('a token goes only to a project that the user allowed', async () => {
  const setup = { folder: '/app', image: undefined, registries, rules: undefined }

  await saveToken('npm.example.com/private', 'abc.123')

  await assert.rejects(npmrcFor(setup), { code: 'SIGN_IN_NEEDED', message: /altrove login/ })

  allow('/app', 'npm.example.com/private')
  assert.equal(
    await npmrcFor(setup),
    `@acme:registry=https://npm.example.com/private/
@tools:registry=https://npm.example.com/private/
//npm.example.com/private/:_authToken=abc.123`
  )
  await assert.rejects(npmrcFor({ ...setup, folder: '/other' }), { code: 'SIGN_IN_NEEDED' })
  await assert.rejects(saveToken('npm.example.com', 'a" -T ""\nb'), { code: 'BAD_TOKEN' })
})

test('the rules take the place of the ones of before, and nothing else', async () => {
  const folder = repository('app', { 'rules.md': 'Of the project\n' })
  const setup = { folder, commit: 'HEAD', image: undefined, registries: {}, rules: 'rules.md' }

  write('.config/altrove/rules.md', "Mine, with 'quotes' and $HOME\n")
  write('station/.claude/CLAUDE.md', 'Of the agent\n')

  await prepareStation('lab-1', setup, '')
  await prepareStation('lab-1', setup, '')

  const read = (file: string) => readFileSync(join(station, file), 'utf8')

  const rules = `<!-- altrove: start -->
Mine, with 'quotes' and $HOME

Of the project
<!-- altrove: end -->
`
  assert.equal(read('.claude/CLAUDE.md'), `Of the agent\n\n${rules}`)
  assert.equal(read('.codex/AGENTS.md'), rules)

  rmSync(join(home, '.config'), { recursive: true })
  await prepareStation('lab-1', undefined, '')
  assert.equal(read('.claude/CLAUDE.md').trim(), 'Of the agent')
  assert.equal(existsSync(join(station, '.codex/AGENTS.md')), false)
})

test('the sign-ins are not in the kept part, and only the agents read them', async () => {
  write('station/.npmrc', 'color=false\n')
  await prepareStation('lab-1', undefined, '//npm.example.com/:_authToken=abc')

  assert.equal(
    readFileSync(join(station, '.npmrc'), 'utf8'),
    'color=false\n\n# altrove: start\n//npm.example.com/:_authToken=abc\n# altrove: end\n'
  )
})

test('a job waits for an image only if there is none, and starts with one that is behind', async () => {
  const folder = repository('My App', {
    'station/setup.sh': 'true',
    'station/rules.md': 'one',
    'pnpm-lock.yaml': 'one',
    'index.js': '',
    '.gitignore': '.env',
  })

  write('code/My App/station/.env', 'SECRET=1')

  const image = { recipe: 'station', memory: 5, allow: ['/a\\.key$', 'b'] }
  const said: string[] = []
  const station = { name: 'lab-1' }
  const node = { node: 'one', ssh: 'gate', revision: nodeRevision(), station }

  const ask = (images: string[], recipes: object[]) =>
    ensureImage(
      { ...node, images, recipes } as never,
      { folder, commit: 'HEAD', image, rules: 'station/rules.md' },
      (text) => said.push(text)
    )

  const orders = () => {
    const file = join(home, 'orders/list')
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []
  }

  const name = await ask([], [])
  assert.match(name, /^project-my-app-[0-9a-f]{12}$/)
  assert.match(orders()[0]!, new RegExp(`^${name} [0-9a-f]{16} wait$`))
  assert.match(said[0]!, /first time/)
  assert.match(
    readFileSync(join(home, 'orders/options'), 'utf8'),
    /^SCAN_ALLOW=\(\/a\\\.key\$\)\|\(b\)$/m
  )
  assert.equal(
    existsSync(join(home, 'orders/project/station/.env')),
    false,
    'only what is committed'
  )

  const id = orders()[0]!.split(' ')[1]
  await ask([name], [{ image: name, id, state: 'built' }])
  assert.equal(orders().length, 1)

  write('code/My App/index.js', 'changed')
  write('code/My App/station/rules.md', 'changed')
  commit(folder)
  await ask([name], [{ image: name, id, state: 'built' }])
  assert.equal(orders().length, 1, 'the code and the rules do not make a new image')

  write('code/My App/pnpm-lock.yaml', 'two')
  commit(folder)
  await ask([name], [{ image: name, id, state: 'built' }])
  assert.equal(orders().length, 2)
  assert.doesNotMatch(orders()[1]!, /wait/)
})

test('a second clone of the same repository reuses the image of the first', async () => {
  const first = repository('My App', {
    'station/setup.sh': 'true',
    'index.js': '',
  })

  const other = join(home, 'code/other/My App')
  mkdirSync(join(other, '..'), { recursive: true })
  execFileSync('git', ['clone', '-q', first, other])

  const image = { recipe: 'station' }
  const station = { name: 'lab-1' }
  const node = { node: 'one', ssh: 'gate', revision: nodeRevision(), station }

  const firstName = await ensureImage(
    { ...node, images: [], recipes: [] } as never,
    { folder: first, commit: 'HEAD', image, rules: undefined },
    () => {}
  )

  const orders = () => readFileSync(join(home, 'orders/list'), 'utf8').trim().split('\n')
  const id = orders()[0]!.split(' ')[1]

  const secondName = await ensureImage(
    { ...node, images: [firstName], recipes: [{ image: firstName, id, state: 'built' }] } as never,
    { folder: other, commit: 'HEAD', image, rules: undefined },
    () => {}
  )

  assert.equal(secondName, firstName)
  assert.equal(orders().length, 1)
})

test('a recipe that is not committed says so', async () => {
  const folder = repository('app', { 'index.js': '' })
  const station = { name: 'lab-1' }
  const node = { node: 'one', ssh: 'gate', revision: nodeRevision(), station }
  const placed = { ...node, images: [], recipes: [] }

  await assert.rejects(
    ensureImage(
      placed as never,
      { folder, commit: 'HEAD', rules: undefined, image: { recipe: 'station' } },
      () => {}
    ),
    { code: 'NO_RECIPE' }
  )
})

test('the stations get one commit, and an edit that is not in it is not ignored', () => {
  const folder = repository('app', { '.altrove.json': { rules: 'rules.md' }, 'rules.md': 'one' })
  const { commit: first } = pin(projectAt(folder).setup!)
  assert.match(first, /^[0-9a-f]{40}$/)

  write('code/app/rules.md', 'two')
  assert.equal(pin(projectAt(folder).setup!).commit, first)

  write('code/app/.altrove.json', { rules: 'other.md' })
  assert.throws(() => pin(projectAt(folder).setup!), { code: 'NOT_COMMITTED' })
})
