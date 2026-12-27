import { createHash } from 'node:crypto'
import { globSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { ROOT } from '../handoff/src/root.ts'
import { ageOf, VERSION } from './versions.ts'

export const NODE_FILES = join(ROOT, 'node')

/** Changes with the content of the files in a folder, with their names and with which of them can run. */
export function revisionOf(folder: string, exclude: string[] = []): string {
  const hash = createHash('sha256')
  const files = globSync('**/*', { cwd: folder, exclude }).toSorted()

  for (const file of files) {
    const stat = statSync(join(folder, file))
    if (!stat.isFile()) continue

    const content = readFileSync(join(folder, file))
    hash.update(`${file}\0${stat.mode & 0o100}\0${content.length}\0`).update(content)
  }

  return hash.digest('hex').slice(0, 16)
}

/** What a node is asked to have. The documentation does not count: it is not installed. */
export const nodeRevision = () => revisionOf(NODE_FILES, ['README.md'])

export interface NodeAge {
  state: 'current' | 'behind' | 'newer'
  /** The two versions, if both are releases and different. */
  versions: string
}

/**
 * The content decides whether a node differs, because the scripts can be the same in two releases. The version only says
 * which of the two is newer: another computer can have updated the node.
 */
export function ageOfNode(node: { revision: string; version: string }, here = VERSION): NodeAge {
  if (node.revision === nodeRevision()) return { state: 'current', versions: '' }

  const age = ageOf(node.version, here)

  return {
    state: age === 'newer' ? 'newer' : 'behind',
    versions: age ? `${node.version}, here ${here}` : '',
  }
}

/** Of the code that the background service runs, and of what it copies to the stations. */
export function codeRevision() {
  return [import.meta.dirname, join(ROOT, 'handoff/src')]
    .map((folder) => revisionOf(folder, ['test']))
    .join('-')
}
