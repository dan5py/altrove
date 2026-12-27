/**
 * For every connection to a station, before what the user asks for all computers: whoever is root there could use their
 * keys. The alias says it too, but in the configuration of SSH the first answer wins.
 */
export const PRIVATE = ['ForwardAgent=no', 'ForwardX11=no', 'PermitLocalCommand=no'].flatMap(
  (option) => ['-o', option]
)

/** The same for Git, where the other side is a station. In the environment, which wins over every configuration. */
export const GIT_PRIVATE = { GIT_SSH_COMMAND: `ssh ${PRIVATE.join(' ')}` }
