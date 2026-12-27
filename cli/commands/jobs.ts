import { basename } from 'node:path'
import { Cli, z } from 'incur'

import { EndedJob, freeStation } from '../end-job.ts'
import { forward as openPort } from '../forward.ts'
import { jobOn } from '../jobs.ts'
import { elapsed, next, show, table } from '../layout.ts'
import { branchesOfProject, knownProjects, projectAt } from '../project.ts'
import { serviceRunning } from '../service.ts'
import { startJob } from '../start-job.ts'
import { listStations, StationList } from '../stations.ts'
import type { StationLine } from '../stations.ts'
import { waitForSetup } from '../workspace.ts'

/** An agent is told what it is for, or it would send the user to T3 Code or write a tunnel of its own. */
function forwardHint(name: string, agent: boolean) {
  return {
    command: `forward <port> ${name}`,
    description: agent
      ? 'show the user a page of the station on localhost'
      : 'forward a station port to localhost',
  }
}

const startSync = { command: 'service install', description: 'start background sync (off)' }

const station = z
  .string()
  .optional()
  .describe('Station of the job. Default: the job of the current folder')

export const list = Cli.command({
  description: 'List the stations and their jobs',
  options: z.object({
    resources: z.boolean().default(false).describe('Show CPUs, memory and disk'),
  }),
  output: StationList,
  async run({ agent, options, ok }) {
    const listed = await listStations(options.resources)
    const busy = listed.stations.filter(({ state }) => state === 'busy')
    const interrupted = listed.stations.filter(({ state }) => state === 'interrupted')

    return ok(
      listed,
      next([
        ...(listed.syncing ? [] : [startSync]),
        ...listed.stations.flatMap(({ conflicts = [] }) =>
          conflicts.map((folder) => ({
            command: `sync ${folder}`,
            description: `show the conflict in ${basename(folder)} (sync paused)`,
          }))
        ),
        ...(agent ? busy.map(({ name }) => forwardHint(name, agent)) : []),
        ...interrupted.map(({ name }) => ({
          command: `done ${name}`,
          description: 'clean up the interrupted job',
        })),
        ...(listed.stations.length || listed.silent.length
          ? []
          : [{ command: 'create <name>', description: 'create a station' }]),
      ])
    )
  },
  render({ stations, silent, syncing }) {
    const known = stations.length
      ? stationTable(stations)
      : show(silent.length ? 'No stations reachable' : 'No stations yet')

    return [
      known,
      ...(silent.length
        ? ['', show('Unreachable nodes'), ...silent.map((line) => `  ${line}`)]
        : []),
      ...(syncing ? [] : ['', show('Background sync stopped')]),
    ].join('\n')
  },
})

/** The columns of the resources are there only if the list has them. */
function stationTable(stations: StationLine[]): string {
  const withResources = stations.some(({ memory }) => memory !== undefined)

  return table(
    [
      'STATION',
      'STATE',
      'NODE',
      'WORK',
      'TIME',
      'LOCAL FOLDER',
      ...(withResources ? ['CPUS', 'MEMORY', 'DISK'] : []),
    ],
    stations.map((station) => cellsOf(station, withResources))
  )
}

function cellsOf(station: StationLine, withResources: boolean): string[] {
  const {
    name,
    node,
    running,
    state,
    project = '',
    branches = [],
    folder = '-',
    startedAt,
    conflicts,
  } = station

  const work = {
    free: '-',
    busy: `${project} (${branches.join(', ')})`,
    held: 'on hold, no job',
    starting: project,
    interrupted: project,
    emptying: project || '-',
    unassigned: 'not empty, no local job',
    failed: 'last reset failed, next job retries',
  }[state]

  // While it starts or empties, a station goes off and on by itself.
  const isOff = !running && !['starting', 'emptying'].includes(state)

  const resources = [station.cpus, station.memory, station.disk].map((amount) => amount ?? '-')

  return [
    name,
    [state, conflicts && '(conflict)', isOff && '(off)'].filter(Boolean).join(' '),
    node,
    work,
    startedAt ? elapsed(startedAt) : '-',
    folder,
    ...(withResources ? resources : []),
  ]
}

export const job = Cli.command({
  description: 'Start a job for this project on a free station',
  args: z.object({
    branch: z
      .string({ error: 'Branch missing: altrove job <branch>' })
      .describe('Branch to work on. Created if missing here and on the remote'),
  }),
  options: z.object({
    on: z.string().optional().describe('Station or group of stations. Remembered per project'),
    base: z
      .array(z.string())
      .default([])
      .describe('Where a new branch starts. For one repo: <repo>=<branch>. Repeatable'),
    only: z.array(z.string()).default([]).describe('Take only this repo. Repeatable'),
  }),
  output: z.object({
    station: z.string(),
    branch: z.string(),
    repositories: z.array(z.object({ name: z.string(), from: z.string(), commit: z.string() })),
    here: z.string().describe('Local folder'),
    there: z.string().describe('Folder on the station'),
    inT3: z.string().describe('Project and environment in T3 Code'),
  }),
  examples: [
    { args: { branch: 'feat/search' }, description: 'on a free station' },
    {
      args: { branch: 'fix/login' },
      options: { on: 'work', base: ['develop'] },
      description: 'in the group work, from develop',
    },
  ],

  async run({ args, options, agent, ok }) {
    const { branch } = args
    const { on, base, only } = options
    const started = await startJob({ branch, on, bases: base, only })
    const { station: name, mac, workspace } = started.job
    const isExchanging = await serviceRunning()

    const commands = [
      { command: `wait ${name}`, description: 'wait for the dependencies' },
      forwardHint(name, agent),
      ...(isExchanging ? [] : [startSync]),
    ]

    return ok(
      {
        station: name,
        branch,
        repositories: started.repos,
        here: mac,
        there: `${workspace} (ssh ${name})`,
        inT3: `${started.title} on ${name}`,
      },
      next(commands)
    )
  },

  render({ station: name, branch, repositories, here, there, inT3 }) {
    const from = repositories.map((repo) => {
      const start = `${repo.from} at ${repo.commit}`
      return repositories.length > 1 ? `${repo.name}: ${start}` : start
    })

    return show(`Started ${branch} on ${name}`, [
      ['From', from],
      ['Local', here],
      ['Station', there],
      ['T3 Code', inT3],
    ])
  },
})

export const projects = Cli.command({
  description: 'List the local projects that can have a job',
  output: z.object({
    projects: z.array(
      z.object({
        name: z.string(),
        folder: z.string(),
        group: z.string().optional().describe('The stations it is tied to, after its first job'),
      })
    ),
  }),
  run: () => ({ projects: knownProjects() }),
  render: ({ projects: known }) =>
    table(
      ['PROJECT', 'STATIONS', 'FOLDER'],
      known.map(({ name, folder, group = '-' }) => [name, group, folder])
    ),
})

export const branches = Cli.command({
  description: 'List the branches that a job of this project can continue or start from',
  output: z.object({
    base: z.string().describe('Where a new branch starts. Empty if each repo has its own'),
    bases: z.array(z.string()).describe('What --base accepts'),
    branches: z.array(z.string()).describe('Existing ones, not open in another folder'),
  }),
  run: () => branchesOfProject(projectAt(process.cwd())),
  render: ({ base, branches: names }) =>
    show('Branches', [
      ['New from', base || 'the default branch of each repo'],
      ['Existing', names],
    ]),
})

export const wait = Cli.command({
  description: 'Wait for the dependencies of a job. Shows the log if they fail',
  args: z.object({ station }),
  output: z.object({ station: z.string(), workspace: z.string() }),
  async run({ args, agent, ok }) {
    const waited = jobOn(args.station)
    await waitForSetup(waited)

    const { station: name, workspace } = waited

    return ok({ station: name, workspace }, next([forwardHint(name, agent)]))
  },
  render: ({ station: name, workspace }) =>
    show(`Dependencies installed on ${name}`, [['Station', workspace]]),
})

/** `main.ts` runs it. This is what the help shows. */
export const run = Cli.command({
  description: 'Run a command in the matching folder of the station',
  args: z.object({
    command: z
      .array(z.string(), { error: 'Command missing: altrove run <command>' })
      .describe('Command and its options'),
  }),
  examples: [
    { args: { command: ['pnpm test'] }, description: 'in the folder of the job' },
    { args: { command: ['"pnpm build && pnpm start"'] }, description: 'a line for the shell' },
  ],
  run: () => undefined,
})

export const forward = Cli.command({
  description: 'Forward a station port to localhost until the job ends',
  args: z.object({
    port: z.coerce
      .number({ error: 'Port missing: altrove forward <port>' })
      .int()
      .min(1)
      .max(65_535)
      .describe('Port of the station. If in use here, takes the next free one'),
    station,
  }),
  output: z.object({ station: z.string(), port: z.number(), address: z.string() }),
  async run({ args }) {
    const { station: name } = jobOn(args.station)
    const here = await openPort(name, args.port)

    return { station: name, port: args.port, address: `http://localhost:${here}` }
  },
  render: ({ station: name, port, address }) =>
    show(`Forwarded port ${port} of ${name}`, [
      ['Address', address],
      ['Closes', 'when the job ends'],
    ]),
})

export const done = Cli.command({
  description: 'End a job or a hold, and free the station. Refuses if work would be lost',
  args: z.object({
    station: z
      .string()
      .optional()
      .describe('Station of the job, or on hold. Default: the job of the current folder'),
  }),
  options: z.object({
    discard: z
      .boolean()
      .default(false)
      .describe(
        'Discard uncommitted changes of a job, with a copy in the repo. Also drops a job whose repo or station is gone'
      ),
  }),
  output: EndedJob,
  run: ({ args, options }) => freeStation(args.station, options.discard),
  render: ({ station: name, state, notes }) =>
    show(state === 'free' ? `Freed ${name}` : `Dropped the job on ${name}`, [
      [notes.length === 1 ? 'Note' : 'Notes', notes],
    ]),
})
