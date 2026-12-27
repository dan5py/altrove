import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * The folder of `package.json`. This code runs from `handoff` and `cli` in the repository, and from `dist` in the package,
 * which has the files for the nodes and the stations in the same place as the repository. There is none on a station.
 */
export const ROOT = findRoot(import.meta.dirname)

function findRoot(folder: string): string {
  const parent = dirname(folder)
  return parent === folder || existsSync(join(folder, 'package.json')) ? folder : findRoot(parent)
}
