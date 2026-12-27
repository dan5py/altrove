import { askSecret, askYes, isInteractive } from './ask.ts'
import { Problem } from './problem.ts'
import type { ProjectSetup } from './project.ts'
import { allow, isAllowed, readToken, saveToken } from './tokens.ts'

/** As npm writes it: the address without the protocol, and without the `/` at the end. */
const nameOf = (address: string) => address.replace(/^https:\/\//, '').replace(/\/+$/, '')

/** The registries of a project, without repeating the ones that have several scopes. */
function registriesOf({ registries }: ProjectSetup) {
  return [...new Set(Object.values(registries).map(nameOf))]
}

/**
 * The lines of `.npmrc` that let a station install the private packages of a project. Asks for what is missing. Where
 * nobody can answer, such as for a job that starts from T3 Code, it says which command to run.
 */
export async function npmrcFor(setup: ProjectSetup): Promise<string> {
  const { folder, registries } = setup
  const tokens = new Map<string, string>()

  for (const registry of registriesOf(setup)) {
    const known = isAllowed(folder, registry) ? await readToken(registry) : undefined
    tokens.set(registry, known ?? (await askFor(folder, registry)))
  }

  return [
    ...Object.entries(registries).map(
      ([scope, address]) => `${scope}:registry=https://${nameOf(address)}/`
    ),
    ...[...tokens].map(([registry, token]) => `//${registry}/:_authToken=${token}`),
  ].join('\n')
}

/** Asks again also for the tokens that are known, because they expire. Gives the registries. */
export async function signIn(setup: ProjectSetup): Promise<string[]> {
  const registries = registriesOf(setup)
  for (const registry of registries) await askFor(setup.folder, registry, true)

  return registries
}

async function askFor(folder: string, registry: string, renew = false): Promise<string> {
  if (!isInteractive()) {
    throw new Problem(
      'SIGN_IN_NEEDED',
      `Sign-in needed for ${registry}\nIn a terminal: cd ${folder} && altrove login`
    )
  }

  if (!isAllowed(folder, registry)) {
    const question = `Project   ${folder}\nRegistry  ${registry}\n\nAgents on its stations can read the token. Allow?`
    if (!(await askYes(question))) throw new Problem('CANCELLED', `No access to ${registry}`)
  }

  const known = await readToken(registry)
  const token = known && !renew ? known : await askToken(registry, known)

  allow(folder, registry)

  return token
}

async function askToken(registry: string, known: string | undefined): Promise<string> {
  const keep = known ? ' [Enter: keep current]' : ''
  const token = (await askSecret(`Read-only token for ${registry}${keep}`)) || known
  if (!token) throw new Problem('CANCELLED', `No token for ${registry}`)

  if (token !== known) await saveToken(registry, token)

  return token
}
