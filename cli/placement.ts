import { nodes } from './config.ts'
import { plain } from './layout.ts'
import { order, OrderRefused, statusOf } from './node.ts'
import type { NodeStatus, StationInfo } from './node.ts'
import { Problem } from './problem.ts'

export interface Placed {
  node: string
  ssh: string
  station: StationInfo
  images: string[]
  recipes: NodeStatus['recipes']
  /** Of the scripts of the node. */
  revision: string
  version: string
}

export const groupOf = (name: string) => name.replace(/-\d+$/, '')

/** Asks all nodes at once. A node that does not answer is only a problem if its station is needed. */
export async function look(): Promise<{ placed: Placed[]; silent: string[] }> {
  const placed: Placed[] = []
  const silent: string[] = []
  await Promise.all(
    Object.entries(nodes()).map(async ([node, { ssh }]) => {
      try {
        const { stations, ...rest } = await statusOf(ssh)
        placed.push(...stations.map((station) => ({ node, ssh, station, ...rest })))
      } catch (error) {
        silent.push(`${node}: ${plain((error as Error).message)}`)
      }
    })
  )

  return { placed: placed.toSorted((a, b) => a.station.name.localeCompare(b.station.name)), silent }
}

export async function place(name: string): Promise<Placed> {
  const { placed, silent } = await look()
  const found = placed.find(({ station }) => station.name === name)
  if (!found) {
    throw new Problem('NO_STATION', [`Station ${name} not found`, ...silent].join('\n'), ['list'])
  }

  return found
}

/** A lost reply can precede the reset. Only a refusal from the gate can reopen the exchange. */
export async function release(
  ssh: string,
  name: string,
  proof: string[],
  refused: () => void
): Promise<void> {
  try {
    await order(ssh, 'reset', name, '-', 'later', ...proof)
  } catch (error) {
    const now = await place(name).catch(() => undefined)
    if (now && ['clean', 'cleaning', 'failed'].includes(now.station.state)) return
    if (now?.station.state === 'used' && error instanceof OrderRefused) {
      refused()

      throw new Problem('WORK_ON_STATION', error.message)
    }

    throw new Problem(
      'RESET_UNKNOWN',
      `Reset status unknown. If it had a job, its sync is paused\n${(error as Error).message}`,
      [`done ${name}`]
    )
  }
}
