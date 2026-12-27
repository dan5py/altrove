import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { execa } from 'execa'

import { makeImage } from './node.ts'
import { groupOf } from './placement.ts'
import type { Placed } from './placement.ts'
import { Problem } from './problem.ts'
import type { PinnedSetup, ProjectImage } from './project.ts'
import { ageOfNode } from './revision.ts'
import { run } from './run.ts'

/** With one of these at the top of the repository, a change of the dependencies makes a new image. */
const LOCKFILES = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'uv.lock',
  'poetry.lock',
  'Cargo.lock',
  'go.sum',
  'composer.lock',
  'Gemfile.lock',
]

type ImageSetup = Pick<PinnedSetup, 'folder' | 'commit' | 'rules'> & { image: ProjectImage }

/**
 * Gives the name of a project's image on the node of a station. A job waits for the build only if the node has no image
 * at all: one that is behind is good enough to start with, and the next job finds the new one.
 */
export async function ensureImage(
  placed: Placed,
  setup: ImageSetup,
  say: (text: string) => void
): Promise<string> {
  const { folder, commit, image } = setup
  const name = await nameOf(folder, groupOf(placed.station.name))
  const id = await versionOf(setup)

  const kept = placed.recipes.find((recipe) => recipe.image === name)
  if (!placed.images.includes(name)) {
    say(
      `Building the image for ${basename(folder)} on node ${placed.node} (first time, about 10 minutes)`
    )
    await sendRecipe(placed, { folder, commit, image, name, id }, true)
  } else if (kept?.id !== id) {
    // A build that cannot start must not stop the work. `altrove doctor` finds one that fails later.
    await sendRecipe(placed, { folder, commit, image, name, id }, false)
      .then(() => say('Image update started, ready for the next job'))
      .catch((error: Error) => say(`Image not updated: ${error.message}`))
  }

  return name
}

/**
 * The same for every clone of a repository, and different for another one whose folder has the same name. Also different
 * in each group of stations: a fork starts from the same commit, and must not choose what runs in the stations of others.
 */
async function nameOf(folder: string, group: string): Promise<string> {
  const roots = await run('git', ['-C', folder, 'rev-list', '--max-parents=0', 'HEAD'])

  const id = createHash('sha256')
    .update(`${group} ${roots.split('\n').at(-1)}`)
    .digest('hex')

  const plain = basename(folder)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 30)

  return `project-${plain}-${id.slice(0, 12)}`
}

/**
 * Changes with what the image is made of, not at every commit: a job brings the rest up to date by itself, also the rules
 * and `job.sh`, which are usually in the folder of the recipe.
 */
async function versionOf({ folder, commit, image, rules }: ImageSetup): Promise<string> {
  const { recipe } = image
  const paths = [`${recipe}/`, ...LOCKFILES]
  const tree = await run('git', ['-C', folder, 'ls-tree', '-r', commit, '--', ...paths])

  const files = tree.split('\n').map((line) => ({ line, path: line.split('\t')[1] }))
  if (!files.some(({ path }) => path === `${recipe}/setup.sh`)) {
    throw new Problem('NO_RECIPE', `No ${recipe}/setup.sh in the last commit of ${folder}`)
  }

  const used = files.filter(({ path }) => path !== rules && path !== `${recipe}/job.sh`)

  return createHash('sha256')
    .update(JSON.stringify([used.map(({ line }) => line), image]))
    .digest('hex')
    .slice(0, 16)
}

interface Recipe {
  folder: string
  commit: string
  image: ProjectImage
  name: string
  id: string
}

/** Gives the node what the image is made from. With `wait` this ends when the image is there. */
async function sendRecipe(placed: Placed, recipe: Recipe, wait: boolean): Promise<void> {
  const { name, id } = recipe
  const { state, versions } = ageOfNode(placed)
  if (state === 'newer') {
    throw new Problem(
      'NODE_NEWER',
      `Node ${placed.node} is newer (${versions})\nUpdate Altrove on this computer`
    )
  }

  if (state === 'behind') {
    throw new Problem('NODE_BEHIND', `Node ${placed.node} is outdated`, ['update'])
  }

  const archive = await pack(recipe)

  try {
    await makeImage(placed.ssh, { name, id, archive }, wait)
  } catch (error) {
    throw new Problem('IMAGE_FAILED', `Image ${name} not built\n${(error as Error).message}`)
  }
}

/** The archive that the node expects. Git makes it, so the files of the project are never written on this computer. */
async function pack({ folder, commit, image }: Recipe): Promise<Uint8Array> {
  const { recipe, memory, disk, allow = [] } = image

  const options = {
    RECIPE: recipe,
    COMMIT: commit,
    MEMORY: memory && `${memory}GiB`,
    DISK: disk && `${disk}GiB`,
    SCAN_ALLOW: allow.map((pattern) => `(${pattern})`).join('|'),
  }

  const lines = Object.entries(options).map(([key, value]) => `${key}=${value ?? ''}\n`)

  const { stdout } = await execa(
    'git',
    [
      '-C',
      folder,
      'archive',
      `--add-virtual-file=options:${lines.join('')}`,
      '--prefix=project/',
      commit,
    ],
    { encoding: 'buffer' }
  )

  return stdout
}
