import { z } from 'zod'

import { addNode } from './add-node.ts'
import { nodes } from './config.ts'
import { isAlive, load } from './jobs.ts'
import { statusOf } from './node.ts'
import { ageOfNode } from './revision.ts'
import { installService, isServiceBehind } from './service.ts'

export const Part = z.object({
  what: z.string(),
  state: z
    .enum(['current', 'behind', 'newer', 'updated', 'failed'])
    .describe('newer: a newer Altrove, on another computer, has updated the node'),
  detail: z.string().optional(),
})

export type Part = z.output<typeof Part>

/** Brings the sync and the nodes to the version of this computer. What a project needs comes with its jobs. */
export async function updateAll(): Promise<Part[]> {
  const parts = [await updateService()]

  // One at a time, because the installer writes in the terminal and can ask for a password.
  for (const [name, { ssh }] of Object.entries(nodes())) parts.push(await updateNode(name, ssh))

  return parts
}

async function updateService(): Promise<Part> {
  const what = 'background sync'
  if (!(await isServiceBehind())) return { what, state: 'current' }

  if (load().some(({ starting }) => starting && isAlive(starting))) {
    return { what, state: 'behind', detail: 'a job is starting, retry when it is ready' }
  }

  return attempt(what, async () => {
    await installService()
    return { state: 'updated' }
  })
}

async function updateNode(name: string, ssh: string): Promise<Part> {
  const what = `node ${name}`

  return attempt(what, async () => {
    const { state, versions } = ageOfNode(await statusOf(ssh))
    if (state === 'current') return { state }
    if (state === 'newer') {
      return { state, detail: `${versions}: update Altrove on this computer` }
    }

    await addNode(name, undefined, undefined)

    return { state: 'updated' }
  })
}

/** One part that fails does not stop the others. */
async function attempt(what: string, update: () => Promise<Omit<Part, 'what'>>): Promise<Part> {
  try {
    return { what, ...(await update()) }
  } catch (error) {
    return { what, state: 'failed', detail: (error as Error).message }
  }
}
