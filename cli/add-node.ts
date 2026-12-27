import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'

import { knownNode, rememberNode } from './config.ts'
import { addNodeAlias, NODE_KEY, STATION_KEY, statusOf } from './node.ts'
import { Problem } from './problem.ts'
import { NODE_FILES, nodeRevision } from './revision.ts'
import { run } from './run.ts'
import { VERSION } from './versions.ts'

/**
 * Turns a Linux machine that the user can reach over SSH, as root or with sudo, into a node, or updates it. Gives its
 * stations. `givenHost` is needed only the first time.
 */
export async function addNode(
  name: string,
  givenHost: string | undefined,
  givenAddress: string | undefined
): Promise<string[]> {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new Problem(
      'BAD_NAME',
      `Invalid node name: ${name}\nStart with a lowercase letter, then only lowercase letters, digits and -`
    )
  }

  const known = knownNode(name)
  const host = givenHost ?? known?.host
  if (!host) {
    throw new Problem(
      'HOST_NEEDED',
      `No SSH host known for node ${name}\nSet it: altrove node add ${name} <host>`
    )
  }

  // What the user's own SSH configuration makes of the name he typed.
  const settings = new Map(
    (await run('ssh', ['-G', host])).split('\n').map((setting) => {
      const [key = '', value = ''] = setting.split(/ (.*)/s)
      return [key, value] as const
    })
  )

  const hostname = settings.get('hostname') ?? host

  const address = givenAddress ?? (host === known?.host ? known.address : undefined) ?? hostname

  await copyInstaller(host)
  console.error(`Preparing node ${name} on ${host}\n`)
  await install(host, address)

  const alias = `altrove-${name}`
  addNodeAlias(alias, {
    address: hostname,
    port: settings.get('port') ?? '22',
    hostKeyAlias: settings.get('hostkeyalias'),
    knownHosts: settings.get('userknownhostsfile'),
  })

  const { stations } = await statusOf(alias)

  rememberNode(name, { ssh: alias, host, address })

  return stations.map((station) => station.name)
}

async function publicKey(file: string, comment: string): Promise<string> {
  const path = join(homedir(), '.ssh', file)
  if (!existsSync(path)) {
    await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', path])
  }

  return `${path}.pub`
}

/** One for each run, because another computer can be at it with the same user. */
const FOLDER = `~/.altrove-node-${randomUUID().slice(0, 8)}`

async function copyInstaller(host: string): Promise<void> {
  const nodeKey = await publicKey(NODE_KEY, `altrove: orders to nodes from ${hostname()}`)
  const stationKey = await publicKey(STATION_KEY, `altrove: access to stations from ${hostname()}`)

  const files = await execa('tar', ['--no-xattrs', '-cf', '-', '-C', NODE_FILES, '.'], {
    encoding: 'buffer',
    env: { COPYFILE_DISABLE: '1' },
  })

  const send = async (input: Uint8Array, command: string) => {
    const sent = await execa('ssh', [host, command], {
      input,
      reject: false,
      stdout: 'ignore',
      stderr: 'inherit',
    })
    if (sent.failed) throw new Problem('NO_ACCESS', `Cannot copy the installer to ${host}`)
  }

  await send(files.stdout, `mkdir -p ${FOLDER}/keys && tar -xf - -C ${FOLDER}`)

  await send(readFileSync(nodeKey), `cat > ${FOLDER}/keys/node.pub`)
  await send(readFileSync(stationKey), `cat > ${FOLDER}/keys/station.pub`)
}

async function install(host: string, address: string): Promise<void> {
  const script = `cd ${FOLDER} && $(command -v sudo) ./install --address ${address} --node-key keys/node.pub --station-key keys/station.pub --revision ${nodeRevision()} --version ${VERSION} --client "\${SSH_CONNECTION%% *}"; code=$?; rm -rf ${FOLDER}; exit $code`

  // With a terminal, because sudo may ask for a password. Without the words of ssh when the connection ends. What the
  // installer says goes to stderr, because stdout is for the result.
  const installed = await execa('ssh', ['-t', '-o', 'LogLevel=ERROR', host, script], {
    stdio: ['inherit', process.stderr, process.stderr],
    reject: false,
  })
  if (installed.failed) {
    throw new Problem('NOT_INSTALLED', `Installation on ${host} not finished\nSafe to run again`)
  }
}
