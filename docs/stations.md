# Stations

`altrove list` shows the stations of all your nodes, and `altrove doctor` checks them.

## Size

`altrove list --resources` shows the CPU cores, memory and disk that each station can use. To choose them for a new station, with memory and disk in GiB:

```sh
altrove create dev-1 --memory 8 --disk 40 --cpus 6
```

What you leave out is copied from the station with the highest number in the same group, or comes from the [settings of the node](../node/README.md#settings) if there is none. So `altrove create dev-2` makes a station like `dev-1`, on the same node. If you have several nodes, choose one with `--on` for the first station of a group.

A node allows as many stations as fit in its memory: one with 8 GiB, three with 16 GiB. To change that, edit `MAX_STATIONS` in its settings.

To resize a station, pass only what you want to change:

```sh
altrove resize dev-1 --cpus 8
```

It applies at once, even during a job. While a station is not free, you can raise its memory but not lower it.

## Updates

The [releases](https://github.com/dan5py/altrove/releases) say what is new. Versions follow [Semantic Versioning](https://semver.org): before 1.0.0, a minor version can have breaking changes.

The background sync asks npm once a day if there is a newer version, and sends one notification for each. `altrove doctor` and `altrove update` show what it found. Nothing updates by itself. To turn this off, add `"updateCheck": false` to `~/.config/altrove/config.json`.

Update the package with the package manager that installed it, then the rest with `altrove update`:

| Package manager | Command                               |
| --------------- | ------------------------------------- |
| npm             | `npm install --global altrove@latest` |
| pnpm            | `pnpm add --global altrove@latest`    |
| Yarn 1          | `yarn global add altrove@latest`      |
| Bun             | `bun add --global altrove@latest`     |

```sh
altrove update
```

Run it after every update of the package: it brings the background sync and the nodes to the version on this computer, and skips what is up to date. `altrove doctor` says what is behind. The [menu bar app](mac.md#the-menu-bar-app) is separate: download it again.

Altrove does not update T3 Code on the stations. You do it from T3 Code: the **Update** button in the sidebar updates everything that is behind, and **Update server** in **Settings > Environments** updates one station. [Updating T3 Code](https://t3.codes/docs/updating) has the details. `altrove doctor` warns when a station and this computer have different versions, and says which one to update. That can wait, unless the station has a version older than 0.1.10, which is too old for jobs.

## Use more than one computer

Install Altrove on the other computer, then add the same node there:

```sh
altrove node add home me@my-server
```

The node lets in both, and none of the computers sees the keys of the others. If it asks for `--address`, use the address that it says, which is the one that the first computer uses.

Then run `altrove link dev-1` for each station that you want to use there. `altrove list` shows a station with a job of another computer as `unassigned`: end the job from the computer that started it.

`altrove update` on any of them updates the node for all. If the node has a newer version than the computer, the command leaves it as it is, and says to update Altrove on that computer first.

To shut a computer out, [remove its keys](../node/README.md#keys) from the node.

## Give Claude a limited token

When you sign in to Claude Code from T3 Code, the station gets your whole claude.ai login, which also opens the connectors of your account. A [token from `claude setup-token`](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) cannot reach the connectors. It lasts a year. To use one:

1. On your computer, run `claude setup-token` and copy the token.
2. Run this command, then paste the token and press Enter. Nothing appears while you paste:

   ```sh
   ssh -t dev-1 'read -rsp "Token: " token && [ "$token" ] && jq -R "{env: {CLAUDE_CODE_OAUTH_TOKEN: .}}" <<<"$token" > /etc/claude-code/managed-settings.d/10-sign-in.json'
   ```

   If it says that the file does not exist, the station has an image from before this feature. Run `altrove update`: when the new image is ready, a free station takes it by itself, and the others at the end of their job.

3. Check that Claude answers: `ssh dev-1 'claude -p "Say hi"'`.
4. Remove the other sign-ins of Claude on the station, if there are any:
   - The login: `ssh dev-1 claude auth logout`.
   - `CLAUDE_CODE_OAUTH_TOKEN` in T3 Code, under **Settings > Providers**, in the **Environment variables** of Claude on that station.
   - `CLAUDE_CODE_OAUTH_TOKEN` in `~/.claude/settings.json` on the station.

Claude then uses the token both from T3 Code and over SSH, and the station keeps it after each job. To replace the token, repeat step 2.

The token has a file of its own so that an agent does not print it by mistake with the other settings, and Claude refuses to open that file. This does not stop an agent that looks for the token: a script, or a search in the whole folder, can read it. Codex and Antigravity do not have that rule.

If a token leaks, revoke it in your claude.ai settings, then check that Claude refuses it. Anthropic [does not document how to revoke one](https://github.com/anthropics/claude-code/issues/119211), and making a new token may leave the old one valid.

## Remove a station

The station must have no job and not be on hold. Repeat its name to confirm:

```sh
altrove remove dev-1 --confirm dev-1
```

It must also be on, so that the node can check it for work first: `altrove start dev-1` turns it on. Its sign-ins and conversations stay on the node, and `altrove create dev-1` on the same node brings them back. [Remove a station](../node/README.md#remove-a-station) says how to delete them too.

## Remove a node

Remove its stations first, then:

```sh
altrove node remove home
```

This computer forgets the node, and the machine stays as it is: [Remove everything](../node/README.md#remove-everything) cleans it. If the machine no longer exists, the command asks you to repeat the name with `--confirm`.

## Uninstall Altrove

End your jobs, then run `altrove service remove` before you remove the package. It leaves its settings in `~/.config/altrove` and `~/.local/state/altrove`, and in `~/.ssh` the keys that start with `id_ed25519_altrove`, `known_hosts_altrove` and `config.d/16-altrove.conf`, which a line at the top of `~/.ssh/config` can include. On a Mac there are also `~/Library/Logs/altrove.sync.log`, the tokens of the registries in the Keychain, with names that start with `altrove-`, and the menu bar app if you installed it.

## Complete commands with Tab

In zsh, save the script once:

```sh
altrove completions zsh | sed "s/ -S ''//" > ~/.altrove-completions.zsh
```

Then load it in `~/.zshrc`, after `compinit`:

```sh
source ~/.altrove-completions.zsh
```

The saved script asks `altrove` for the commands at every Tab, so new commands appear by themselves. If you generated it in `~/.zshrc` instead, every new shell would start more slowly. `sed` removes an empty suffix that makes [Warp](https://www.warp.dev) lose the descriptions.

`altrove completions --help` lists the other shells.
