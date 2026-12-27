import { git, line } from './git.ts'

/**
 * Signs the commits that no remote has yet. Files and staged content stay as they are, because every new
 * commit keeps the tree of the old one.
 */
export function signUnpublished(repo: string): number {
  if (!line(repo, ['for-each-ref', '--count=1', 'refs/remotes'])) {
    throw new Error('No remote branches: cannot tell which commits are already published')
  }

  const head = line(repo, ['rev-parse', 'HEAD'])

  const commits = line(repo, ['rev-list', '--reverse', '--topo-order', head, '--not', '--remotes'])
    .split('\n')
    .filter(Boolean)

  const renamed = new Map<string, string>()
  for (const commit of commits) {
    const raw = git(repo, ['cat-file', 'commit', commit]).out
    const signed = /^gpgsig/m.test(raw.slice(0, raw.indexOf('\n\n')))

    const [tree = '', parents = '', name = '', email = '', date = ''] = git(repo, [
      'show',
      '--no-patch',
      '--no-show-signature',
      '--date=raw',
      '--format=%T%n%P%n%an%n%ae%n%ad',
      commit,
    ]).out.split('\n')

    const before = parents.split(' ').filter(Boolean)
    const after = before.map((parent) => renamed.get(parent) ?? parent)
    if (signed && after.every((parent, i) => parent === before[i])) continue

    renamed.set(
      commit,
      line(repo, ['commit-tree', '-S', tree, ...after.flatMap((parent) => ['-p', parent])], {
        env: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date },
        input: raw.slice(raw.indexOf('\n\n') + 2),
      })
    )
  }

  const newHead = renamed.get(head)
  if (newHead) git(repo, ['update-ref', '-m', 'altrove: sign', 'HEAD', newHead, head])

  return renamed.size
}
