import { forgetNode, knownNode, nodes } from './config.ts'
import { load } from './jobs.ts'
import { aliasesOn, removeSshAlias, statusOf } from './node.ts'
import { Problem } from './problem.ts'

/**
 * Forgets a node without stations: the machine and what is installed there stay as they are. One that does not answer,
 * such as a machine that no longer exists, takes a confirmation. Gives the stations that were forgotten with it.
 */
export async function removeNode(name: string, confirmed: string | undefined): Promise<string[]> {
  const node = knownNode(name)
  if (!node) {
    throw new Problem('NO_NODE', `No node named ${name}\nNodes: ${Object.keys(nodes()).join(', ')}`)
  }

  const status = await statusOf(node.ssh).catch((error: Error) => error)
  const isSilent = status instanceof Error
  if (!isSilent && status.stations.length) {
    const names = status.stations.map((station) => station.name)
    throw new Problem(
      'HAS_STATIONS',
      `Node ${name} still has stations: ${names.join(', ')}\nRemove them first: altrove remove <name>`
    )
  }

  const { sure, unsure } = aliasesOn(node.ssh, node.address)
  checkJobs(name, [...sure, ...unsure])

  if (isSilent && confirmed !== name) {
    const lost = sure.length ? ` and ${sure.join(', ')}` : ''
    throw new Problem(
      'NOT_CONFIRMED',
      `Node ${name} unreachable, stations not checked\nForget ${name}${lost} anyway: altrove node remove ${name} --confirm ${name}`
    )
  }

  // Only what is certainly of this node. An alias that leads nowhere does no harm.
  for (const station of sure) removeSshAlias(station)
  removeSshAlias(node.ssh)
  forgetNode(name)

  return sure
}

function checkJobs(node: string, stations: string[]): void {
  const job = load().find(({ station }) => stations.includes(station))
  if (!job) return

  throw new Problem('HAS_JOB', `Station ${job.station} on node ${node} has a job`, [
    `done ${job.station}`,
  ])
}
