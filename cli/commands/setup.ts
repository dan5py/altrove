import { styleText } from 'node:util'
import { Cli, z } from 'incur'

import { addNode } from '../add-node.ts'
import { Check, doctor as check, SIGNED_OUT } from '../doctor.ts'
import { count, next, plain, show } from '../layout.ts'
import { hasAlias } from '../node.ts'
import { Problem } from '../problem.ts'
import { projectAt } from '../project.ts'
import { signIn } from '../registries.ts'
import { removeNode } from '../remove-node.ts'
import { installService, removeService, startService } from '../service.ts'
import { Part, updateAll } from '../update.ts'

export const node = Cli.create('node', {
  description: 'Manage the machines that host stations',
})
  .command('add', {
    description: 'Set up a Linux machine as a node (10 minutes), or update it',
    args: z.object({
      name: z
        .string({ error: 'Node name missing' })
        .describe('Name of the node: a lowercase letter, then lowercase letters, digits and -'),
      host: z
        .string()
        .optional()
        .describe('SSH host, such as me@my-server. Remembered after the first time'),
    }),
    options: z.object({
      address: z
        .string()
        .optional()
        .describe('Address or name of the node, if different from the SSH host'),
    }),
    examples: [{ args: { name: 'home', host: 'me@my-server' } }],
    output: z.object({ node: z.string(), stations: z.array(z.string()) }),
    async run({ args, options, ok }) {
      const stations = await addNode(args.name, args.host, options.address)
      const create = { command: `create <name> --on ${args.name}`, description: 'create a station' }

      // Of another computer.
      const links = stations
        .filter((name) => !hasAlias(name))
        .map((name) => ({ command: `link ${name}`, description: 'use it here too' }))

      return ok({ node: args.name, stations }, next(stations.length ? links : [create]))
    },
    render: ({ node: name, stations }) =>
      show(`Prepared node ${name}`, [['Stations', stations.join(', ') || 'none yet']]),
  })
  .command('remove', {
    description: 'Forget a node that has no stations. The machine is unchanged',
    args: z.object({
      name: z
        .string({ error: 'Node name missing: altrove node remove <name>' })
        .describe('Name of the node'),
    }),
    options: z.object({
      confirm: z
        .string()
        .optional()
        .describe('Repeat the name if the node is unreachable. Agents: ask the user first'),
    }),
    output: z.object({
      node: z.string(),
      forgotten: z.array(z.string()).describe('Stations of an unreachable node'),
    }),
    async run({ args, options }) {
      return { node: args.name, forgotten: await removeNode(args.name, options.confirm) }
    },
    render: ({ node: name, forgotten }) =>
      show(`Forgot node ${name}`, [
        ['Stations', forgotten.length ? `forgotten: ${forgotten.join(', ')}` : undefined],
        [
          'Machine',
          'unchanged. To clean it: https://github.com/dan5py/altrove/blob/main/node/README.md#remove-everything',
        ],
      ]),
  })

export const service = Cli.create('service', {
  description: 'Manage background sync',
})
  .command('install', {
    description: 'Start background sync, now and at login',
    output: z.object({ running: z.boolean(), log: z.string() }),
    run: async () => ({ running: true, log: await installService() }),
    render: ({ log }) =>
      show('Started background sync', [
        ['Runs', 'now and at login'],
        ['Log', log],
      ]),
  })
  .command('start', {
    description: 'Start background sync again if it stopped',
    output: z.object({ running: z.boolean() }),
    async run() {
      await startService()
      return { running: true }
    },
    render: () => show('Started background sync'),
  })
  .command('remove', {
    description: 'Stop background sync and remove it from login',
    output: z.object({ running: z.boolean() }),
    async run() {
      await removeService()
      return { running: false }
    },
    render: () => show('Removed background sync'),
  })

export const login = Cli.command({
  description: 'Sign in to the private registries of this project',
  output: z.object({ registries: z.array(z.string()) }),
  async run() {
    const { setup, name } = projectAt(process.cwd())
    if (!setup || !Object.keys(setup.registries).length) {
      throw new Problem('NO_REGISTRY', `No registries in .altrove.json of ${name}`)
    }

    return { registries: await signIn(setup) }
  },
  render: ({ registries }) =>
    show('Signed in', [
      ['Registries', registries],
      ['Tokens', 'used from the next job'],
    ]),
})

export const update = Cli.command({
  description: 'Update background sync and nodes',
  output: z.object({ parts: z.array(Part) }),
  async run() {
    const parts = await updateAll()
    if (parts.some(({ state }) => state === 'failed')) process.exitCode = 1

    return { parts }
  },
  render({ parts }) {
    const lines = parts.flatMap(({ what, state, detail }) => [
      `${styleText(COLORS[state], state.padEnd(8))}  ${what}`,
      ...(detail ? [`          ${plain(detail).replaceAll('\n', '\n          ')}`] : []),
    ])

    return [...lines, '', show(conclusionOf(parts))].join('\n')
  },
})

function conclusionOf(parts: Part[]): string {
  const has = (state: Part['state']) => parts.some((part) => part.state === state)
  if (has('failed') || has('behind') || has('newer')) return 'Some parts were not updated'

  return 'Everything is up to date'
}

const COLORS = {
  current: 'dim',
  behind: 'yellow',
  newer: 'yellow',
  updated: 'green',
  failed: 'red',
} as const

export const doctor = Cli.command({
  description: 'Check the setup and show how to fix it. Changes nothing',
  output: z.object({ problems: z.number(), checks: z.array(Check) }),
  async run() {
    const checks = await check()
    const problems = checks.filter(({ ok }) => !ok).length
    if (problems) process.exitCode = 1

    return { problems, checks }
  },
  render({ problems, checks }) {
    const groups = Object.entries(Object.groupBy(checks, ({ where }) => where))
    const width = Math.max(...checks.map(({ what }) => plain(what).length))

    const lines = groups.flatMap(([where, inside = []], i) => [
      ...(i ? [''] : []),
      titleOf(plain(where)),
      ...inside.flatMap((one) => linesOf(one, width)),
    ])

    const warnings = checks.filter(({ ok, remedy }) => ok && remedy).length

    const found = [
      ...(problems ? [count(problems, 'problem')] : []),
      ...(warnings ? [count(warnings, 'warning')] : []),
    ]

    return [...lines, '', show(found.join(', ') || 'All checks passed')].join('\n')
  },
})

/** The node of a station is dim: it has a title of its own above. */
function titleOf(where: string): string {
  const [node, station] = where.split(' / ')
  if (!station) return styleText('bold', where)

  return `${styleText('dim', `${node} /`)} ${styleText('bold', station)}`
}

/** A value that is fine is dim, so that the eye stops at the problems. */
function linesOf(check: Check, width: number): string[] {
  const { what, detail, remedy } = check
  const indent = ' '.repeat(width + 10)

  const row = `  ${labelOf(check)}  ${plain(what).padEnd(width)}  `
  if (!remedy) return [row + styleText('dim', plain(detail))]

  const fix = plain(remedy).replaceAll('\n', `\n${indent}     `)

  // In its color, because the other agents of the line are fine.
  const shown = plain(detail)
    .split(', ')
    .map((part) => (part.endsWith(SIGNED_OUT) ? styleText('yellow', `! ${part}`) : part))
    .join(', ')

  return [row + shown, `${indent}${styleText('dim', 'Fix:')} ${fix}`]
}

function labelOf({ ok, remedy }: Check): string {
  if (!ok) return styleText('red', 'FAIL')

  return remedy ? styleText('yellow', 'WARN') : styleText('green', 'ok  ')
}
