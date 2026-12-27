import { connect } from 'node:net'

import { PRIVATE } from '../handoff/src/ssh.ts'
import { Problem } from './problem.ts'
import { run } from './run.ts'

const PORTS_TO_TRY = 20

/**
 * Makes a port of a station answer on this computer, on the same port if it is free. Gives the port here. The tunnel
 * closes when the job ends, because the station restarts.
 */
export async function forward(station: string, port: number): Promise<number> {
  const open = await openTunnel(station, port)
  if (open) return open

  const here = await freePort(port)

  // A connection of its own: the shared one closes after five minutes without commands, and the tunnel with it.
  await run('ssh', [
    '-fNL',
    `${here}:localhost:${port}`,
    ...PRIVATE,
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ControlPath=none',
    station,
  ])

  return here
}

/** The port here of a tunnel that an earlier command opened. */
async function openTunnel(station: string, port: number): Promise<number | undefined> {
  // A small Linux can have no `ps`. A second tunnel then takes the next free port.
  const commands = (await run('ps', ['-axo', 'command=']).catch(() => '')).split('\n')
  for (const command of commands) {
    const [, here, there, name] = /^ssh -fNL (\d+):localhost:(\d+) .* (\S+)$/.exec(command) ?? []
    if (Number(there) === port && name === station) return Number(here)
  }

  return undefined
}

async function freePort(first: number): Promise<number> {
  const last = Math.min(first + PORTS_TO_TRY, 65_536)
  for (let port = first; port < last; port++) if (!(await isUsed(port))) return port

  throw new Problem('NO_FREE_PORT', `Local ports ${first} to ${last - 1} are all in use`)
}

/** On a Mac ssh takes a port from a server that listens on all addresses, without an error. So it is asked first. */
async function isUsed(port: number): Promise<boolean> {
  const answers = await Promise.all(['127.0.0.1', '::1'].map((host) => isAnswering(host, port)))
  return answers.includes(true)
}

function isAnswering(host: string, port: number): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const socket = connect({ host, port })
  socket.once('connect', () => resolve(true))
  socket.once('error', () => resolve(false))

  return promise.finally(() => socket.destroy())
}
