import { Cli, z } from 'incur'

import {
  exchange,
  Outcome,
  resolve as endConflicts,
  sign as signCommits,
  summaryOf,
} from '../exchange.ts'
import { count, next, plain, show } from '../layout.ts'
import { lastExchanges, serviceRunning } from '../service.ts'
import { CONFLICT } from './exit-codes.ts'

const args = z.object({
  folder: z.string().optional().describe('Folder of the job. Default: the current one'),
})

export const sync = Cli.command({
  description: 'Sync with the station now. Exits with 3 on a conflict',
  args,
  output: z.object({ repositories: z.array(Outcome) }),
  run(context) {
    const repositories = exchange(context.args.folder)
    exitOnConflict(repositories)

    return { repositories }
  },
  render: ({ repositories }) => summaryOf(repositories),
})

export const resolve = Cli.command({
  description: 'Resolve a conflict: local changes win',
  args,
  output: z.object({
    repositories: z.array(Outcome),
    isNewConflict: z
      .boolean()
      .describe('The agent changed the same lines again after the conflict was shown'),
  }),
  run(context) {
    const { outcomes, isNewConflict } = endConflicts(context.args.folder)
    exitOnConflict(outcomes)

    return { repositories: outcomes, isNewConflict }
  },
  render({ repositories, isNewConflict }) {
    const news = 'Not resolved: new agent changes on the same lines\n\n'
    return `${isNewConflict ? news : ''}${summaryOf(repositories)}`
  },
})

export const sign = Cli.command({
  description: 'Sign the commits that are not on a remote',
  args,
  output: z.object({
    repositories: z.array(z.object({ folder: z.string(), signed: z.number() })),
  }),
  run: (context) => ({ repositories: signCommits(context.args.folder) }),
  render({ repositories }) {
    const total = repositories.reduce((sum, { signed }) => sum + signed, 0)
    const isOne = repositories.length === 1

    return show(`Signed ${count(total, 'commit')}`, [
      [
        isOne ? 'Repo' : 'Repos',
        repositories.map(({ folder, signed }) => (isOne ? folder : `${folder} (${signed})`)),
      ],
    ])
  },
})

export const log = Cli.command({
  description: 'Show the last lines of the background sync log',
  output: z.object({ running: z.boolean(), lines: z.array(z.string()) }),
  async run({ ok }) {
    const running = await serviceRunning()
    const start = { command: 'service install', description: 'start background sync' }

    return ok({ running, lines: lastExchanges() }, next(running ? [] : [start]))
  },
  render({ running, lines }) {
    const title = show(`Background sync ${running ? 'running' : 'stopped'}`)
    return [
      title,
      '',
      ...(lines.length ? lines : ['no entries yet']).map((line) => `  ${plain(line)}`),
    ].join('\n')
  },
})

function exitOnConflict(outcomes: Outcome[]): void {
  if (outcomes.some(({ state }) => state === 'conflict')) process.exitCode = CONFLICT
}
