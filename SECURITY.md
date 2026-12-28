# Security

Altrove gives coding agents computers of their own, so that they work there and not on yours. That limits what an agent's mistake can reach, but Altrove is not a security product, and a station is not a hardened sandbox for hostile code. This page says what a station can reach, what comes back to your computer, and what is up to you.

## Report a vulnerability

Report it privately through [GitHub security advisories](https://github.com/dan5py/altrove/security/advisories/new), not in a public issue. Say what an attacker needs, what they gain and how to reproduce it. One person maintains Altrove, so a reply may take a few days.

Only the latest version on npm gets fixes.

## What a station can reach

**The internet, but not your network.** The connections of a station reach no private address and no other station, and on the node only DNS and DHCP. The node resolves names for the stations, so they can learn the ones that your network or VPN knows.

**The node, through a bug in the kernel.** Stations are containers: they share the kernel of the node, the agents can use `sudo` in them, and Docker works inside. If you run code that you expect to be hostile, use a node that holds nothing else.

**The accounts you sign in to.** Altrove sends no SSH keys to a station, and no access to GitHub or GitLab. But the sign-in of an agent can open more than its models:

- Claude Code can use the connectors of your claude.ai account, such as a calendar or a mailbox. They are off on the stations, but a hostile agent can turn them on again. [Give Claude a limited token](docs/stations.md#give-claude-a-limited-token), or disconnect the ones that it must never reach.
- Codex, signed in with ChatGPT, can use the [apps connected to your account](https://learn.chatgpt.com/docs/config-file/config-reference). They are off on the stations too, and a hostile agent can turn them on again: disconnect the ones that it must never reach. If you want them on a station, run `ssh dev-1 codex features enable apps`, which stays after each job.

**The registry tokens of the project.** Agents can read them during a job, and stations reach the internet. Use read-only tokens. A project gets a token only after you agree. On your computer, tokens are in the Keychain on macOS, and on Linux in a file that only your user can read, not encrypted.

## What comes back to your computer

Only Git commits and files, inside the folder of the job. Altrove checks their names, and Git hooks do not run while they arrive. An agent can move the branch of the job and make new ones, but it cannot move a branch that you already had.

**Review the code before you run it.** An agent can write anything in the files of the job. Altrove runs none of it on your computer, but you do when you start the project, or when you commit and the project keeps its Git hooks in its own files.

**Git filters run on what arrives.** If your Git configuration has filters or merge drivers, such as those of git-crypt, the `.gitattributes` of the project say on which files they run, and a station can change that. With git-crypt, it could get a file decrypted. Use a node and stations that you trust for such a project. Git LFS downloads nothing during a sync: `git lfs pull` gets the files after you have looked.

**The terminal shows what a station prints.** `altrove run` and `ssh` pass it on as it is, with the escape sequences that can change the title, the clipboard or the text on the screen, if your terminal allows it.

**The background sync asks npm for new versions.** Once a day it reads the latest version of the `altrove` package from `registry.npmjs.org`. The request says nothing about you or your projects, and nothing is installed. You can [turn it off](docs/stations.md#updates).

## What stays on a station

**Some things outlive a job.** The sign-ins of the agents, the conversations, the settings in the kept folders, the package caches and a copy of each repository stay on the station. A hostile job can read them, and can leave something there for the next job. Keep code that you don't trust in a group of stations of its own, such as `untrusted-1`.

**The rest is deleted.** A station is not emptied while its repositories have commits, changes or stashes that your computer does not have, or while there are `.env` files or loose files in the home folder. Other files that Git ignores, databases and Docker volumes go away with the job.

## T3 Code

**Its connection to a station is not encrypted.** Whoever is between your computer and the node can read it and take it over. Use a private network that you trust, or a VPN, and never open these ports to the internet.

**It shows what a station says.** The app keeps the sign-ins of the preview browser of each station apart, but the pages load from your computer. While a thread of a hostile station is open, the station can make the app open an address that it chooses, even one in your private network, and learn the title of the page, but not its content.

**A link lets agents work on the other machine.** Under **Linked environments** in T3 Code, never give a station a link to your computer, or its agents could read your threads and work there. Decline it also if a thread of a station asks for it. The network rules of the node stop such a link over a private address, but not over T3 Connect or another public address. A link from your computer to a station lets your agents [delegate work to it](docs/jobs.md#delegate-from-an-agent-on-your-computer). What the station answers then reaches an agent on your computer, and a hostile station can use that to give it instructions.

**A free station can ask for a job.** While the background sync runs on a Mac, this is how you start one from T3 Code. A hostile station can use it to open the window that asks for the branch, and to check whether you have a project whose owner and name it already knows. Nothing starts until you confirm: cancel if you did not ask for it.

## The node

**Its key controls the stations.** With it, a computer can create, hold, empty and remove them, and make the images they start from, but not discard work. Each computer that uses the node has its own, in `~/.ssh`. [Remove it from the node](node/README.md#keys) if you lose the computer.

**A project cannot run anything on the node itself.** What it asks for in `.altrove.json` runs in containers there, and cannot name folders outside the project.

**It downloads the newest tools every night.** T3 Code, the agents and the other tools come from the addresses of their makers, without fixed versions. Incus comes from the packages of Zabbly, whose key is checked, and is updated with the system if the machine has `unattended-upgrades`.

**The installer changes the machine.** This matters if you use it for something else too. It turns on IP forwarding, which Incus needs, lets programs listen on addresses that the machine does not have yet (`net.ipv4.ip_nonlocal_bind`), and can add a swap file, an exemption for your address in sshd, and rules in ufw and Docker. [What the installer changes](node/README.md#what-the-installer-changes) lists everything. It does not filter the traffic between the other networks of the machine.
