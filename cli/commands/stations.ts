import { Cli, z } from 'incur'
import { renderUnicodeCompact } from 'uqr'

import { next, show } from '../layout.ts'
import { Limits, order } from '../node.ts'
import { place } from '../placement.ts'
import {
  createStation,
  holdStation,
  Invitation,
  invite,
  linkHere,
  removeStation,
  resizeStation,
} from '../stations.ts'

const args = z.object({
  name: z.string({ error: 'Station name missing' }).describe('Name of the station'),
})

const gib = z.coerce.number().int().positive().optional()

const limits = z.object({
  memory: gib.describe('Memory, in GiB'),
  disk: gib.describe('Disk, in GiB'),
  cpus: z.coerce.number().int().positive().optional().describe('CPU cores'),
})

export const create = Cli.command({
  description: 'Create a station with the limits of its group and link it to T3 Code',
  args,
  options: limits.extend({
    on: z.string().optional().describe('Node. Default: the node of its group, or the only one'),
    link: z.boolean().default(true).describe('Open T3 Code to link it. Skip with --no-link'),
  }),
  output: Limits.extend({
    station: z.string(),
    address: z.string().optional().describe('What T3 Code asks to add'),
    forTheUser: z.string(),
  }),
  async run({ args: { name }, options, ok }) {
    const { on, memory, disk, cpus, link: linked } = options
    const got = await createStation(name, on, { memory, disk, cpus })

    const signIn = `Sign in to each agent once: T3 Code > Settings > Providers, then choose ${name}`
    if (!linked) {
      const later = { command: `link ${name}`, description: 'link it to T3 Code' }
      return ok({ station: name, ...got, forTheUser: signIn }, next([later]))
    }

    const address = await linkHere(name)

    return {
      station: name,
      address,
      ...got,
      forTheUser: `${confirmIn(name, address)}. ${signIn}`,
    }
  },
  render: ({ station, address, cpus, memory, disk }) =>
    show(`Created ${station}`, [
      ['CPUs', cpus ?? undefined],
      ['Memory', memory ?? undefined],
      ['Disk', disk ?? undefined],
      ['Confirm', address && `${address} in T3 Code (then shown as ${station})`],
      ['Sign in', `T3 Code > Settings > Providers, then choose ${station} (once per agent)`],
    ]),
})

export const resize = Cli.command({
  description: 'Change the CPUs, memory or disk of a station immediately',
  args,
  options: limits,
  output: Limits.extend({ station: z.string() }),
  examples: [
    { args: { name: 'work-1' }, options: { cpus: 8, memory: 12 }, description: 'disk unchanged' },
  ],
  async run({ args: { name }, options }) {
    return { station: name, ...(await resizeStation(name, options)) }
  },
  render: ({ station, cpus, memory, disk }) =>
    show(`Resized ${station}`, [
      ['CPUs', cpus ?? undefined],
      ['Memory', memory ?? undefined],
      ['Disk', disk ?? undefined],
    ]),
})

export const link = Cli.command({
  description: 'Link a station to T3 Code',
  args,
  options: z.object({
    show: z.boolean().default(false).describe('Show a QR code for another device instead'),
  }),
  output: z.object({
    station: z.string(),
    address: z.string().optional().describe('What T3 Code asks to add'),
    forTheUser: z.string().optional(),
    invitation: Invitation.optional(),
  }),
  async run({ args: { name }, options, ok }) {
    if (options.show) return { station: name, invitation: await invite(name, 'device') }

    const address = await linkHere(name)
    const phone = { command: `link ${name} --show`, description: 'link another device' }

    return ok({ station: name, address, forTheUser: confirmIn(name, address) }, next([phone]))
  },
  render({ station, address, invitation }) {
    if (!invitation) {
      return show(`Opened T3 Code to link ${station}`, [
        ['Confirm', `${address} in T3 Code (then shown as ${station})`],
      ])
    }

    const facts = show(`Scan to link ${station}, or add it by hand`, [
      ['Link', invitation.link],
      ['Address', invitation.address],
      ['Code', invitation.code],
      ['Valid', 'once, for 15 minutes'],
    ])

    return `${renderUnicodeCompact(invitation.appLink)}\n\n${facts}`
  },
})

function confirmIn(name: string, address: string): string {
  return `Confirm ${address} in T3 Code: it is ${name}`
}

export const hold = Cli.command({
  description: 'Keep a free station for work without a job. No job takes it until altrove done',
  args,
  output: z.object({ station: z.string() }),
  async run({ args: { name }, ok }) {
    await holdStation(name)

    return ok({ station: name }, next([{ command: `done ${name}`, description: 'free it' }]))
  },
  render: ({ station }) => show(`Put ${station} on hold`),
})

const Turned = z.object({ station: z.string(), running: z.boolean() })

export const start = Cli.command({
  description: 'Start a station',
  args,
  output: Turned,
  run: ({ args: { name } }) => turn('start', name),
  render: ({ station }) => show(`Started ${station}`),
})

export const stop = Cli.command({
  description: 'Stop a station',
  args,
  output: Turned,
  run: ({ args: { name } }) => turn('stop', name),
  render: ({ station }) => show(`Stopped ${station}`),
})

export const remove = Cli.command({
  description: 'Remove a free station. Its sign-ins stay on the node',
  args,
  options: z.object({
    confirm: z
      .string()
      .optional()
      .describe('Repeat the name to confirm. Agents: ask the user first'),
  }),
  output: z.object({ station: z.string(), node: z.string(), forTheUser: z.string() }),
  async run({ args: { name }, options }) {
    const on = await removeStation(name, options.confirm)

    return {
      station: name,
      node: on,
      forTheUser: `Remove ${name} from T3 Code > Settings > Environments. To restore it with its sign-ins and conversations: altrove create ${name} --on ${on}`,
    }
  },
  render: ({ station, node }) =>
    show(`Removed ${station}`, [
      ['Kept', `sign-ins and conversations (node ${node})`],
      ['T3 Code', `remove it from Settings > Environments`],
      ['Restore', `altrove create ${station} --on ${node}`],
    ]),
})

async function turn(verb: 'start' | 'stop', name: string) {
  const { ssh } = await place(name)
  await order(ssh, verb, name)

  return { station: name, running: verb === 'start' }
}
