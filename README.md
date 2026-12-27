<p align="center">
  <img src="./assets/icon.svg" width="96" height="96" alt="Altrove icon: a rock in the sea" />
</p>

<h1 align="center">Altrove</h1>

<p align="center">Your own cloud of computers for coding agents, on machines you already have.</p>

_Altrove_ is Italian for "elsewhere", which is where your coding agents work. You drive them from [T3 Code](https://t3.codes), as you do on your computer. There are three concepts:

- A **node** is a Linux machine that you own or rent. Altrove sets it up.
- A **station** is a Linux container on a node, ready for Claude Code, Codex and Antigravity. T3 Code shows it under a fixed name.
- A **job** assigns a free station to one branch of your project, until you end it.

```sh
cd ~/code/my-app
altrove job feat/search     # a clean station gets the branch
                            # talk to the agents in T3 Code; their work appears in ~/code/my-app.dev-1
altrove done                # all the work is on your computer, and the station is free again
```

- Agents can install, break and start over on the station, not on your computer. They reach the internet, but not your private network.
- Your edits and the agent's meet in an ordinary Git worktree on your computer. There is nothing to pull or push.
- Agents keep working while your computer sleeps.
- Stations need no access to your Git remotes. You review, sign and push the commits from your computer.

A station keeps your sign-ins, your conversations, the package caches and a copy of the repositories it worked on. Everything else, databases included, is thrown away after each job. [SECURITY.md](SECURITY.md) says what a station can reach.

## Get started

You need:

- A Mac or Linux computer with T3 Code, Node.js 24 or later, and Git 2.45 or later. Altrove runs here.
- A Linux machine for the node, physical or virtual: Ubuntu 24.04 or 26.04, or Debian 13, on amd64 or arm64, with 60 GiB of free disk. 8 GiB of memory fits one station, 16 GiB fits three. You need SSH access to it, as root or with sudo.
- A private network or a VPN between the two, such as Tailscale or WireGuard, because the connection of T3 Code to a station is not encrypted.

### 1. Install

| Package manager | Command                        |
| --------------- | ------------------------------ |
| npm             | `npm install --global altrove` |
| pnpm            | `pnpm add --global altrove`    |
| Yarn 1          | `yarn global add altrove`      |
| Bun             | `bun add --global altrove`     |

Yarn 2 and later cannot install global commands: use one of the others. `npx`, `pnpm dlx` and similar do not work either, because the background sync runs from the installed files. Altrove always runs on Node.js, even if you install it with Bun.

If your shell cannot find `altrove`, add the global bin folder of your package manager to your `PATH`.

Then start the background sync, which carries the work between your computer and the stations while you are logged in:

```sh
altrove service install
```

### 2. Add a node

```sh
altrove node add home me@my-server
```

This installs [Incus](https://linuxcontainers.org/incus/) and builds the station image, in about ten minutes. At the end it prints the ports of the node that your computer must reach. If the address that you use for SSH is not the private one, pass the private one with `--address`. [The node](node/README.md) lists what changes on the machine.

### 3. Create a station

```sh
altrove create dev-1
```

T3 Code opens and asks you to confirm the new environment. Then open **Settings > Providers** there, choose `dev-1` and sign in to your agents. You do this once for each station. `altrove link dev-1 --show` links another device, such as your phone.

`altrove doctor` checks the setup and says how to fix any problem.

### 4. Do a job

1. In your project, run `altrove job feat/search`.
2. In T3 Code, open the project, or add `~/code/my-app` if it is not there yet. Choose `dev-1` in **Run on** and write to the agent.
3. When its turn ends, look at the changes in `~/code/my-app.dev-1`. You can edit them there too.
4. Commit there. If you sign your commits, run `altrove sign` for the ones made on the station. Then run `altrove done`, and push the branch from `~/code/my-app`.

`altrove list` shows the stations and what each one is doing.

## Documentation

- [Jobs](docs/jobs.md): branches, dependencies, servers, conflicts, how the sync works, and using a station without a job.
- [Projects](docs/projects.md): private packages, rules for the agents, slow installs, and several repositories in one job.
- [Stations](docs/stations.md): size, updates, sign-ins and removal.
- [T3 Code and the Mac](docs/mac.md): starting a job from T3 Code, and the menu bar app.
- [The node](node/README.md): what is on the machine, its settings, and how to remove everything.
- [Security](SECURITY.md): what a station can reach, the limits to know, and how to report a vulnerability.
- [Releases](https://github.com/dan5py/altrove/releases): what is new in each version.

`altrove --help` lists the commands, and `altrove <command> --help` explains one.

## Contributing

Bug reports, fixes, documentation and new features are all welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up the project and what to check.

Altrove is an independent project, not affiliated with T3 Code or with the makers of the agents.

## License

[MIT](LICENSE)
