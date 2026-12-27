import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'

// T3's database and the list of jobs are in the home folder, which the modules read when they load.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'altrove-clones-')))
process.env.HOME = home

const { folderInT3 } = await import('../t3.ts')
const { rememberGroup } = await import('../config.ts')
const { checkGroup, groupOfRepository, projectAt, repositoryAt } = await import('../project.ts')

after(() => rmSync(home, { recursive: true, force: true }))

function repository(name: string, remote?: string): string {
  const folder = join(home, name)
  execFileSync('git', ['init', '-q', folder])
  if (remote) execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', remote])

  return folder
}

test('finds the project of a clone, whatever the protocol', () => {
  const projects = [
    { folder: repository('local') },
    { folder: repository('old', 'git@github.com:me/app.git'), updated: '2026-01-01' },
    { folder: repository('new', 'https://github.com/Me/App'), updated: '2026-02-01' },
    { folder: repository('gone', 'git@github.com:me/gone.git'), archived: '2026-01-01' },
    { folder: repository('own', 'ssh://git@ssh.example.com:22222/team/sub/tool.git') },
    { folder: repository('mirror', 'git@example.org:me/app.git'), updated: '2026-03-01' },
    { folder: repository('one', 'ssh://git@git.example.org:2222/team/api.git') },
    {
      folder: repository('two', 'ssh://git@git.example.org:3333/team/api.git'),
      updated: '2026-03-01',
    },
    { folder: join(home, 'missing') },
  ]

  mkdirSync(join(home, '.t3/userdata'), { recursive: true })

  using database = new DatabaseSync(join(home, '.t3/userdata/statev2.sqlite'))

  database.exec(
    'create table projection_projects (workspace_root, updated_at, deleted_at, archived_at)'
  )

  const add = database.prepare('insert into projection_projects values (?, ?, null, ?)')
  for (const { folder, updated = '2025-01-01', archived = null } of projects) {
    add.run(folder, updated, archived)
  }

  assert.equal(folderInT3('https://github.com/me/app.git'), join(home, 'new'), 'the last used')
  assert.equal(folderInT3('git@github.com:me/app.git'), join(home, 'new'))
  assert.equal(folderInT3('https://example.com/team/sub/tool.git'), join(home, 'own'))
  assert.equal(folderInT3('ssh://git@git.example.org:2222/team/api.git'), join(home, 'one'))
  assert.throws(() => folderInT3('https://git.example.org/team/api.git'), {
    code: 'SEVERAL_PROJECTS',
  })
  assert.throws(() => folderInT3('https://example.net/me/app.git'), { code: 'SEVERAL_PROJECTS' })
  assert.throws(() => folderInT3('https://github.com/me/gone.git'), { code: 'NO_PROJECT' })
  assert.throws(() => folderInT3('https://github.com/other/app.git'), { code: 'NO_PROJECT' })
})

test('takes one repository out of its group, in the folder that T3 has chosen', () => {
  const group = join(home, 'group')
  mkdirSync(group)

  const api = repository('group/api')

  repository('group/web')

  writeFileSync(
    join(group, '.altrove.json'),
    JSON.stringify({ base: 'beta', repos: { api: {}, web: {} } })
  )

  assert.equal(projectAt(api).folder, group)

  const alone = repositoryAt(api, '/home/ubuntu/api')
  assert.equal(alone.folder, api)
  assert.equal(alone.several, false)
  assert.deepEqual(alone.repos, [
    { name: 'api', source: api, folder: '/home/ubuntu/api', base: 'beta' },
  ])
  assert.throws(() => repositoryAt(api, '/home/ubuntu/my api'), { code: 'BAD_WORKSPACE' })
})

test('refuses a station of another group, until the project moves from the terminal', () => {
  const group = join(home, 'client')
  mkdirSync(group)

  const api = repository('client/api')

  writeFileSync(join(group, '.altrove.json'), JSON.stringify({ repos: { api: {} } }))

  const project = repositoryAt(api, '/home/ubuntu/api')

  checkGroup(project, 'work-1')
  assert.equal(groupOfRepository(project), undefined)

  rememberGroup(api, 'work')
  assert.equal(groupOfRepository(project), 'work')
  checkGroup(project, 'work-2')
  assert.throws(() => checkGroup(project, 'home-1'), { code: 'OTHER_GROUP' })

  rememberGroup(group, 'home')
  checkGroup(project, 'home-1')
  assert.throws(() => checkGroup(project, 'work-1'), { code: 'OTHER_GROUP' })
})
