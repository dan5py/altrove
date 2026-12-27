// Tries the package as a new user would, on a machine that has just been installed:
//   node test/machine/run.ts ubuntu-24.04 | ubuntu-26.04 | debian-13
// The machine is a virtual one, made by QEMU from the cloud image of the distribution. The computer of the user is a
// container with an empty home folder. Needs QEMU, Docker and about 20 GB of disk. Takes 10 to 20 minutes.
// KEEP=1 leaves the machine on at the end, or after a failure, until Ctrl-C.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  createReadStream,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const ROOT = join(import.meta.dirname, '../..')
const ARCH = process.arch === 'arm64' ? 'arm64' : 'amd64'
const MAC = process.platform === 'darwin'

const UBUNTU = 'https://cloud-images.ubuntu.com/releases'

const IMAGES: Record<string, { file: string; sums: string; algorithm: string }> = {
  'ubuntu-24.04': ubuntu('noble', '24.04'),
  'ubuntu-26.04': ubuntu('resolute', '26.04'),
  'debian-13': {
    file: `https://cloud.debian.org/images/cloud/trixie/latest/debian-13-generic-${ARCH}.qcow2`,
    sums: 'SHA512SUMS',
    algorithm: 'sha512',
  },
}

function ubuntu(code: string, version: string) {
  return {
    file: `${UBUNTU}/${code}/release/ubuntu-${version}-server-cloudimg-${ARCH}.img`,
    sums: 'SHA256SUMS',
    algorithm: 'sha256',
  }
}

const name = process.argv[2] ?? ''
if (!IMAGES[name]) {
  console.error(`Say which machine: ${Object.keys(IMAGES).join(', ')}`)
  process.exit(2)
}

// Each distribution has ports of its own, so that all can be tried at the same time.
const shift = Object.keys(IMAGES).indexOf(name) * 10
const SSH = 2322 + shift
const FIRST = { ssh: 2201 + shift, t3: 3774 + shift }

const box = mkdtempSync(join(tmpdir(), 'altrove-machine-'))
let machine: ChildProcess | undefined
let failed = true
try {
  const archive = pack()
  const image = await download(name)
  const address = addressOfThisComputer()
  await startMachine(image, address)
  failed = !(await tryPackage(archive, address))
  if (process.env.KEEP) await sleep(2 ** 31 - 1)
} finally {
  machine?.kill('SIGKILL')
  rmSync(box, { recursive: true, force: true })
}

console.info(failed ? `\n${name}: FAILED` : `\n${name}: all good`)
process.exit(failed ? 1 : 0)

async function download(key: string): Promise<string> {
  const { file, sums, algorithm } = IMAGES[key]!
  const cached = join(homedir(), '.cache/altrove-test', file.split('/').at(-1)!)
  if (existsSync(cached)) return cached

  console.info(`Downloading ${file}`)
  mkdirSync(dirname(cached), { recursive: true })
  execFileSync('curl', ['-fsSL', '-o', `${cached}.part`, file])

  const list = execFileSync('curl', ['-fsSL', join(dirname(file), sums).replace(':/', '://')], {
    encoding: 'utf8',
  })

  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(`${cached}.part`)) hash.update(chunk)

  if (!list.includes(hash.digest('hex'))) throw new Error(`Wrong checksum: ${cached}.part`)

  renameSync(`${cached}.part`, cached)

  return cached
}

/** As the container sees it. The machine does not have it, so its installer has to find out where to listen. */
function addressOfThisComputer(): string {
  const args = [
    'run',
    '--rm',
    '--add-host=host.docker.internal:host-gateway',
    'node:24-trixie-slim',
  ]

  const found = execFileSync('docker', [...args, 'getent', 'ahostsv4', 'host.docker.internal'], {
    encoding: 'utf8',
  })

  return found.split(/\s/)[0]!
}

async function startMachine(image: string, address: string): Promise<void> {
  const key = join(box, 'key')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])

  // The only thing that the machine is told about itself, as by a cloud provider.
  const files: Record<string, string> = {
    '/meta-data': `instance-id: ${name}\nlocal-hostname: node\n`,
    '/vendor-data': '',
    '/user-data': `#cloud-config
package_update: true
users:
  - name: me
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys: ['${readFileSync(`${key}.pub`, 'utf8').trim()}']
write_files:
  - path: /etc/altrove/node.conf
    content: |
      # By itself the node would take only one station with this memory.
      MAX_STATIONS=2
      FIRST_SSH_PORT=${FIRST.ssh}
      FIRST_T3_PORT=${FIRST.t3}
`,
  }

  const server = createServer((request, response) => {
    const content = files[request.url ?? '']
    response.writeHead(content === undefined ? 404 : 200).end(content)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()

  const { port } = server.address() as AddressInfo
  const disk = join(box, 'disk.qcow2')
  execFileSync('qemu-img', ['create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', image, disk, '80G'])

  // Docker on a Mac reaches what listens on localhost. On Linux the container has an address of its own.
  const here = MAC ? '127.0.0.1' : address

  // The ports of the two stations are the same on both sides, because Altrove shows them to the user.
  const forStations = [FIRST.ssh, FIRST.ssh + 1, FIRST.t3, FIRST.t3 + 1]

  const forwards = [[SSH, 22], ...forStations.map((port) => [port, port])].map(
    ([port, there]) => `hostfwd=tcp:${here}:${port}-:${there}`
  )

  const options = [
    `-machine ${ARCH === 'arm64' ? 'virt' : 'q35'} -cpu host -accel ${MAC ? 'hvf' : 'kvm'}`,
    '-smp 5 -m 6G -display none -device virtio-rng-pci -device virtio-net-pci,netdev=net',
    `-netdev ${['user', 'id=net', ...forwards].join(',')}`,
    `-smbios type=1,serial=ds=nocloud;s=http://10.0.2.2:${port}/`,
    `-drive file=${disk},if=virtio,cache=unsafe,discard=unmap`,
    `-serial file:${join(box, 'console.log')}`,
    firmware(),
  ]

  const program = ARCH === 'arm64' ? 'qemu-system-aarch64' : 'qemu-system-x86_64'
  machine = spawn(program, words(options.join(' ')), { stdio: 'inherit' })

  console.info(`Starting ${name} (${ARCH})`)

  const login = `-F /dev/null -i ${key} -p ${SSH} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o IdentityAgent=none -o LogLevel=ERROR -o ConnectTimeout=3 me@${here} true`
  for (let tries = 0; tries < 60 && machine.exitCode === null; tries++) {
    if (spawnSync('ssh', words(login)).status === 0) return
    await sleep(3_000)
  }

  throw new Error(
    `The machine does not answer\n${readFileSync(join(box, 'console.log'), 'utf8').slice(-2_000)}`
  )
}

// Not a constant: the code above runs before this line.
function words(line: string): string[] {
  return line.split(' ').filter(Boolean)
}

/** An ARM machine has none of its own. */
function firmware(): string {
  if (ARCH !== 'arm64') return ''

  const places = [
    '/opt/homebrew/share/qemu/edk2-aarch64-code.fd',
    '/usr/share/qemu-efi-aarch64/QEMU_EFI.fd',
  ]

  const found = places.find((place) => existsSync(place))
  if (!found) throw new Error('No UEFI for ARM: install the one of QEMU')

  return `-bios ${found}`
}

function pack(): string {
  execFileSync('npm', ['pack', '--silent', '--pack-destination', box], {
    cwd: ROOT,
    stdio: 'ignore',
  })

  return globSync('altrove-*.tgz', { cwd: box })[0]!
}

/** Runs `scenario.sh` in a container that has only the package and the key of the machine. */
async function tryPackage(archive: string, address: string): Promise<boolean> {
  execFileSync('cp', [join(import.meta.dirname, 'scenario.sh'), box])

  writeFileSync(
    join(box, 'ssh-config'),
    `Host machine\n  HostName ${address}\n  Port ${SSH}\n  User me\n  IdentityFile ~/.ssh/key\n  StrictHostKeyChecking accept-new\n`
  )

  const command = `run --rm -v ${box}:/box:ro node:24-trixie-slim bash /box/scenario.sh /box/${archive}`

  // Without blocking: the machine asks this program about itself at every start.
  const [code] = await once(spawn('docker', words(command), { stdio: 'inherit' }), 'exit')

  return code === 0
}
