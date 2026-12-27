import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'

import { Problem } from './problem.ts'

/** Reads a JSON file and checks its shape. Gives `missing` if there is no such file. */
export function readJson<Schema extends z.ZodType>(
  file: string,
  schema: Schema,
  missing: z.output<Schema>
): z.output<Schema> {
  let content: unknown
  try {
    content = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return missing
    throw new Problem('BAD_FILE', `Cannot read ${file}: ${(error as Error).message}`)
  }

  const checked = schema.safeParse(content)
  if (!checked.success) {
    throw new Problem('BAD_FILE', `Invalid ${file}\n${z.prettifyError(checked.error)}`)
  }

  return checked.data
}

export function writeJson(file: string, content: object, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`, { mode })
}
