# Contributing

Bug reports, fixes, documentation and new features are all welcome. One person maintains Altrove, so a reply may take a few days.

- **Bug:** open an [issue](https://github.com/dan5py/altrove/issues/new/choose) with the output of `altrove doctor`. For a vulnerability, follow [SECURITY.md](SECURITY.md) instead.
- **Small fix:** open a pull request.
- **New feature or large change:** open an issue first, so that we agree on it before you write the code. Altrove does not repeat what T3 Code, Git or Incus already do.

By taking part you accept the [code of conduct](CODE_OF_CONDUCT.md). Contributions are under the [MIT license](LICENSE) of the project.

## Set up

You need Node.js 24 or later, Git 2.45 or later, and [pnpm](https://pnpm.io).

```sh
git clone https://github.com/dan5py/altrove.git
cd altrove
pnpm install
```

To run your clone as the `altrove` command, link `cli/main.ts` into a folder of your `PATH`. If you had installed the package, uninstall it first.

```sh
ln -s "$PWD/cli/main.ts" ~/.local/bin/altrove
```

Commands then use your edits at once. The background sync and the nodes get them with `altrove update`.

## Check a change

| Command      | What it does                                                     |
| ------------ | ---------------------------------------------------------------- |
| `pnpm fix`   | Formats the code and fixes what it can. Prints what is left      |
| `pnpm types` | Checks the types                                                 |
| `pnpm test`  | Runs the tests, in about half a minute. They use no real station |
| `npm pack`   | Builds the JavaScript in `dist` and makes the package            |

`test/install.sh altrove-0.0.0-development.tgz` installs that package with npm, pnpm, Yarn 1 and Bun, in temporary folders.

Add a test for what you fix or add. One of the tests makes random edits: to repeat a run, pass the seed it printed, as in `SEED=111 pnpm test`.

If you change `node`, or how a job starts, syncs or ends, also run the test on a virtual machine. It goes from the installation of the package to the removal of the node:

```sh
node test/machine/run.ts ubuntu-24.04
```

It needs QEMU, Docker and about 20 GB of disk, and takes 6 to 10 minutes. To reuse `station-base` across local runs and cut that to about 4 minutes, save it once with `EXPORT_BASE=/tmp/station-base.tar.zst` and pass `BASE_IMAGE=/tmp/station-base.tar.zst` on later runs. Pass `node`, `jobs` or `multi` as a second argument to run only one part, in about 2 minutes with `BASE_IMAGE`.

On pull requests that touch code, GitHub runs the three parts in parallel on Ubuntu 26.04 with a cached `station-base`, and on all three distributions when `node`, the machine test or the workflow changes (building `station-base` from scratch when `node/image` or `node/install` changes). The nightly run tests all three distributions, and nothing runs after a merge. To test `main` sooner, for example before a big release, choose **Actions > Check > Run workflow**.

## Build the menu bar app

You need a Mac with Xcode 26 or later, and an "Apple Development" certificate, which Xcode makes for free with your Apple account.

```sh
mac/build
```

This puts the app in `~/Applications`, with the version of the last tag of your clone, and starts it. Remove the one that you downloaded, if you have it.

## Where things are

- `cli` runs on the user's computer. `cli/commands` describes the commands with [incur](https://github.com/wevm/incur), and the files next to it do the work.
- `handoff/src` is the sync. It is copied to the stations, which run it without `node_modules`.
- `node` is the machine that hosts the stations. [Its README](node/README.md) explains the parts.
- `mac` is the optional [menu bar app](docs/mac.md#the-menu-bar-app) for macOS.
- `lint` has the style rules that oxlint does not have.
- `test` has the tests of the whole package: `install.sh` installs it, and `machine` runs it on a virtual machine.

[AGENTS.md](AGENTS.md) has the rules that the code follows. They apply to people too.

## Commits and pull requests

`main` changes only through pull requests, also for maintainers. Titles follow [Conventional Commits](https://www.conventionalcommits.org), such as `fix(node): keep the volumes of a free station`. Keep each pull request to one change, and say how you tested it. Its title goes in the release notes, so write it for the people who use Altrove.

## Release a version

For maintainers, all on GitHub:

1. Look at the pull requests merged since the last release, and add the labels that are missing: `breaking`, `enhancement`, `bug` or `documentation`. The release notes list the pull requests by label.
2. In **Actions > Release > Run workflow**, choose what is in the release. That decides the number.
3. GitHub runs the checks, has Apple notarize the menu bar app, publishes the package on npm and creates the tag and the release. For a big one, add a short summary at the top of the notes.

If a job fails, choose **Re-run failed jobs** in the same run.

The version is only in the tags. `package.json` always says `0.0.0-development`, and so does `altrove --version` from a clone.

The environment `apple` on GitHub has what the menu bar app needs, as secrets:

| Secret                       | What it is                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `APPLE_CERTIFICATE`          | The "Developer ID Application" certificate with its key, a `.p12` in Base64    |
| `APPLE_CERTIFICATE_PASSWORD` | The password of the `.p12`                                                     |
| `APPLE_API_KEY`              | The text of the `.p8`, a team key of App Store Connect with the role Developer |
| `APPLE_API_KEY_ID`           | The ID of that key                                                             |
| `APPLE_API_ISSUER`           | The issuer ID, on the same page of App Store Connect                           |

The certificate expires on 26 January 2028. Releases need a new one from then on, and the apps already released keep working.
