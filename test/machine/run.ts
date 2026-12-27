// Tries the package as a new user would, on a machine that has just been installed:
//   node test/machine/run.ts ubuntu-24.04 | ubuntu-26.04 | debian-13
// The machine is a virtual one, made by QEMU from the cloud image of the distribution. The computer of the user is a
// container with an empty home folder. Needs QEMU, Docker and about 20 GB of disk. Takes 5 to 10 minutes.
// KEEP=1 leaves the machine on at the end, or after a failure, until Ctrl-C.
// BASE_IMAGE=FILE imports station-base from an archive instead of building it, when FILE exists.
// EXPORT_BASE=FILE saves station-base to FILE after a real build.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { availableParallelism, homedir, tmpdir } from 'node:os'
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

const USER_DOCKERFILE = [
  'FROM node:24-trixie-slim',
  'RUN apt-get update -qq && apt-get install -yqq git openssh-client >/dev/null 2>&1 && rm -rf /var/lib/apt/lists/*',
  '',
].join('\n')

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
const userTag = `altrove-test-user-${process.pid}`
const baseImagePath = process.env.BASE_IMAGE

const baseImageStat =
  baseImagePath && existsSync(baseImagePath) ? statSync(baseImagePath) : undefined

const baseImage = baseImageStat?.isFile() && baseImageStat.size > 0 ? baseImagePath : undefined

const exportBase = baseImage ? undefined : process.env.EXPORT_BASE
const profile = Boolean(process.env.PROFILE)
const startedAt = Date.now()

function mark(label: string) {
  if (profile) {
    console.info(`[profile] ${label} at +${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
  }
}

let machine: ChildProcess | undefined
let hasUserImage = false
let failed = true
try {
  const prepared = prepareUser(userTag).then((tag) => {
    mark('prepareUser done')
    return tag
  })

  const packed = pack().then((file) => {
    mark('pack done')
    return file
  })

  // They are awaited later: until then an error must not end the program before it cleans up.
  prepared.catch(() => {})
  packed.catch(() => {})

  const image = await download(name)

  mark('download done')

  const here = MAC ? '127.0.0.1' : (linuxGateway() ?? addressOfThisComputer(await prepared))

  const [metaPort, archive, userImage] = await Promise.all([
    startMachine(image, here).then((port) => {
      mark('startMachine done')
      return port
    }),
    packed,
    prepared,
  ])

  const address = MAC ? addressOfThisComputer(userImage) : here

  mark('tryPackage start')
  failed = !(await tryPackage({ archive, address, metaPort, userImage }))
  if (process.env.KEEP) await sleep(2 ** 31 - 1)
} finally {
  machine?.kill('SIGKILL')
  if (hasUserImage) spawnSync('docker', ['rmi', '-f', userTag], { stdio: 'ignore' })
  rmSync(box, { recursive: true, force: true })
}

console.info(failed ? `\n${name}: FAILED` : `\n${name}: all good`)
process.exit(failed ? 1 : 0)

async function runAsync(
  program: string,
  args: string[],
  options: { cwd?: string; input?: string } = {}
): Promise<string> {
  const child = spawn(program, args, {
    cwd: options.cwd,
    stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  })

  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk) => (stdout += String(chunk)))
  child.stderr?.on('data', (chunk) => (stderr += String(chunk)))
  if (options.input !== undefined) child.stdin?.end(options.input)

  const [code] = await once(child, 'exit')
  if (code !== 0) {
    throw new Error(`${program} ${args.join(' ')} failed (${code})\n${stderr.trim()}`)
  }

  return stdout
}

async function download(key: string): Promise<string> {
  const { file, sums, algorithm } = IMAGES[key]!
  const cached = join(homedir(), '.cache/altrove-test', file.split('/').at(-1)!)
  if (existsSync(cached)) return cached

  console.info(`Downloading ${file}`)
  mkdirSync(dirname(cached), { recursive: true })

  const listUrl = join(dirname(file), sums).replace(':/', '://')

  const [, list] = await Promise.all([
    runAsync('curl', ['-fsSL', '-o', `${cached}.part`, file]),
    runAsync('curl', ['-fsSL', listUrl]),
  ])

  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(`${cached}.part`)) hash.update(chunk)

  if (!list.includes(hash.digest('hex'))) throw new Error(`Wrong checksum: ${cached}.part`)

  renameSync(`${cached}.part`, cached)

  return cached
}

/** Builds the user container with Git and SSH while the VM downloads and boots. */
async function prepareUser(tag: string): Promise<string> {
  await runAsync('docker', ['build', '-q', '-t', tag, '-'], { input: USER_DOCKERFILE })
  hasUserImage = true

  return tag
}

/** On Linux, the Docker bridge gateway is known without waiting for the container image. */
function linuxGateway(): string | undefined {
  const found = spawnSync(
    'docker',
    ['network', 'inspect', 'bridge', '-f', '{{(index .IPAM.Config 0).Gateway}}'],
    { encoding: 'utf8' }
  )

  const address = found.stdout.trim()

  return found.status === 0 && /^\d+\.\d+\.\d+\.\d+$/.test(address) ? address : undefined
}

/** As the container sees it. The machine does not have it, so its installer has to find out where to listen. */
function addressOfThisComputer(userImage: string): string {
  const args = ['run', '--rm', '--add-host=host.docker.internal:host-gateway', userImage]

  const found = execFileSync('docker', [...args, 'getent', 'ahostsv4', 'host.docker.internal'], {
    encoding: 'utf8',
  })

  return found.split(/\s/)[0]!
}

async function startServer(key: string): Promise<number> {
  // The only thing that the machine is told about itself, as by a cloud provider.
  const files: Record<string, string> = {
    '/meta-data': `instance-id: ${name}\nlocal-hostname: node\n`,
    '/vendor-data': '',
    '/user-data': `#cloud-config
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
    if (request.method === 'GET' && request.url === '/station-base' && baseImage) {
      response.writeHead(200, { 'Content-Length': statSync(baseImage).size })

      const stream = createReadStream(baseImage)
      stream.on('error', () => response.destroy())
      stream.pipe(response)

      return
    }

    if (request.method === 'PUT' && request.url === '/station-base' && exportBase) {
      mkdirSync(dirname(exportBase), { recursive: true })

      const part = `${exportBase}.part`
      const output = createWriteStream(part)
      let aborted = false

      const cancel = () => {
        if (aborted) return

        aborted = true
        output.destroy()
        rmSync(part, { force: true })
        response.destroy()
      }

      request.on('aborted', cancel)
      output.on('error', cancel)

      output.on('finish', () => {
        if (aborted || !request.complete) {
          cancel()

          return
        }

        renameSync(part, exportBase)
        response.writeHead(200).end()
      })

      request.pipe(output)

      return
    }

    const content = files[request.url ?? '']
    response.writeHead(content === undefined ? 404 : 200).end(content)
  })

  server.requestTimeout = 0
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()

  return (server.address() as AddressInfo).port
}

async function startMachine(image: string, here: string): Promise<number> {
  const key = join(box, 'key')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])

  const port = await startServer(key)
  const disk = join(box, 'disk.qcow2')
  execFileSync('qemu-img', ['create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', image, disk, '80G'])

  // The ports of the two stations are the same on both sides, because Altrove shows them to the user.
  const forStations = [FIRST.ssh, FIRST.ssh + 1, FIRST.t3, FIRST.t3 + 1]

  const forwards = [[SSH, 22], ...forStations.map((port) => [port, port])].map(
    ([port, there]) => `hostfwd=tcp:${here}:${port}-:${there}`
  )

  const cpus = Math.min(5, availableParallelism())

  const options = [
    `-machine ${ARCH === 'arm64' ? 'virt' : 'q35'} -cpu host -accel ${MAC ? 'hvf' : 'kvm'}`,
    `-smp ${cpus} -m 6G -display none -device virtio-rng-pci -device virtio-net-pci,netdev=net`,
    `-netdev ${['user', 'id=net', ...forwards].join(',')}`,
    `-smbios type=1,serial=ds=nocloud;s=http://10.0.2.2:${port}/`,
    `-drive file=${disk},if=virtio,cache=unsafe,discard=unmap`,
    `-serial file:${join(box, 'console.log')}`,
    firmware(),
  ]

  const program = ARCH === 'arm64' ? 'qemu-system-aarch64' : 'qemu-system-x86_64'
  machine = spawn(program, words(options.join(' ')), { stdio: 'inherit' })

  console.info(`Starting ${name} (${ARCH})`)

  const login = words(
    `-F /dev/null -i ${key} -p ${SSH} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o IdentityAgent=none -o LogLevel=ERROR -o ConnectTimeout=3 me@${here} true`
  )

  for (let tries = 0; tries < 360 && machine.exitCode === null; tries++) {
    // Async so the metadata server above keeps answering cloud-init while SSH probes.
    const [code] = await once(spawn('ssh', login, { stdio: 'ignore' }), 'exit')
    if (code === 0) return port

    await sleep(500)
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

async function pack(): Promise<string> {
  await runAsync('npm', ['pack', '--silent', '--pack-destination', box], { cwd: ROOT })

  return globSync('altrove-*.tgz', { cwd: box })[0]!
}

interface PackageRun {
  archive: string
  address: string
  metaPort: number
  userImage: string
}

/** Runs `scenario.sh` in a container that has only the package and the key of the machine. */
async function tryPackage({ archive, address, metaPort, userImage }: PackageRun): Promise<boolean> {
  execFileSync('cp', [join(import.meta.dirname, 'scenario.sh'), box])
  writeFileSync(join(box, 'network-port'), String(metaPort))

  if (baseImage) {
    writeFileSync(join(box, 'base-image-url'), `http://10.0.2.2:${metaPort}/station-base`)
  }

  if (exportBase) {
    writeFileSync(join(box, 'export-base-url'), `http://10.0.2.2:${metaPort}/station-base`)
  }

  writeFileSync(
    join(box, 'ssh-config'),
    [
      'Host machine',
      `  HostName ${address}`,
      `  Port ${SSH}`,
      '  User me',
      '  IdentityFile ~/.ssh/key',
      '  StrictHostKeyChecking accept-new',
      '  ControlMaster auto',
      '  ControlPath ~/.ssh/control-%C',
      '  ControlPersist 5m',
      '',
    ].join('\n')
  )

  const envFlag = profile ? '-e PROFILE=1 ' : ''
  const command = `run --rm ${envFlag}-v ${box}:/box:ro ${userImage} bash /box/scenario.sh /box/${archive}`

  // Without blocking: the machine asks this program about itself at every start.
  const [code] = await once(spawn('docker', words(command), { stdio: 'inherit' }), 'exit')

  return code === 0
}
