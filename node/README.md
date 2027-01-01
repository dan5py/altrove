# Node

A node is a machine that runs stations: Linux containers with Docker, coding agents and a T3 Code server. A station has a disposable part, replaced from an image after every job, and a kept part with the state of T3 Code, the sign-ins and the caches.

## Install

`altrove node add` does all of this for you. To do it by hand, you need Ubuntu 24.04 or 26.04, or Debian 13, on amd64 or arm64. A usable node has at least 8 GiB of memory and 60 GiB of free disk (45 at the very least). Create two ed25519 key pairs on your computer: one for the node and one for the stations. Copy this folder and the two public keys to the machine, then run as root:

```sh
./install --address ADDRESS --node-key node.pub --station-key station.pub --client COMPUTER
```

`ADDRESS` is an IPv4 address or a name that your computers can reach, in a private network or a VPN. The installer refuses a public one: the connection of T3 Code is not encrypted, so its ports must not be open to the internet. It prints the ports the first time. `COMPUTER` is the address that the connections of your computer come from, for the exemption in sshd below. You can leave it out.

`altrove update` on your computer runs it again when this folder changes. You can also run it by hand to change the address or to add keys. Stations that are running get the new address and keys, and storage and the other settings stay as they are. After a change of address, run `altrove create NAME` again for each station: it updates the SSH alias on your computer and links T3. The details are in `/var/log/altrove-install.log`.

### What the installer changes

- **Packages.** It installs the few that are missing, and Incus from the [Zabbly](https://github.com/zabbly/incus) repository. If the machine has `unattended-upgrades`, it updates Incus too.
- **Kernel settings.** Incus turns on IP forwarding. `net.ipv4.ip_nonlocal_bind` lets programs listen on addresses that the machine does not have yet, such as that of a VPN that starts later.
- **Swap.** If there is none, it adds a file of 8 GiB. This needs ext4 or xfs and 60 GiB of free disk.
- **sshd.** OpenSSH 9.8 and later locks out an address after failed logins. If your computer connects from a private address, the installer exempts it, because several computers behind a VPN or a router can share it.
- **Firewall.** It adds a table to nftables, called `altrove`. If the machine has Docker or an active ufw, it lets the traffic of the stations through them.
- **User.** `altrove-gate` receives the commands of your computers.

### Keys

Each computer has two keys: one for `gate`, in `/var/lib/altrove-gate/.ssh/authorized_keys`, and one for the stations, in `/etc/altrove/mac.pub`. The installer adds the keys of the computer that runs it and leaves the others. The comment at the end of a line usually has the name of the computer. To be sure, compare the line with `cat ~/.ssh/id_ed25519_altrove*.pub` there.

To shut a computer out, delete its line from both files, then run `altrove node add NAME` on another one: the stations that are running get the new list, and the others when they start. Also revoke its access to T3 Code on each station, in **Settings > Sharing & access**.

### Settings

Settings are in `/etc/altrove/node.conf`:

| Setting                           | Meaning                                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SSH_ADDRESS`, `LISTEN_ADDRESS`   | What your computers call this machine, and the address it listens on. The installer sets both again at every run                                              |
| `FIRST_T3_PORT`, `FIRST_SSH_PORT` | First port of each kind. Every station takes the next free pair                                                                                               |
| `MAX_STATIONS`, `MEMORY`          | How many stations the gate creates, and the memory of each: 4 GiB, or 6 GiB if the machine has 24 GiB or more, and as many as fit after 3 GiB for the machine |
| `DISK`, `CPUS`                    | Disk and CPU cores of new stations. Add them to change the defaults, `20GiB` and `4`                                                                          |
| `KEPT_DISK`                       | Disk of the kept part of new stations. Add it to change the default, `60GiB`                                                                                  |
| `CACHE_LIMIT_GIB`                 | Size limit of the caches of each station, in GiB. The default is `10`                                                                                         |
| `T3_CHANNEL`                      | Release of T3 Code for new stations: `latest`, `nightly` or `preview`. Use the same as your app                                                               |

## Use

The key of the node can only run `gate`:

```sh
ssh -i node_key altrove-gate@ADDRESS status
ssh -i node_key altrove-gate@ADDRESS create NAME IMAGE
```

The header of `gate` lists all commands. None of them can discard work. On the node itself, `/usr/local/lib/altrove/station` manages one station, and its header lists the commands. `reset NAME --discard` deletes work without asking.

A reset stops if the station holds work that exists nowhere else. `guard.sh` describes what it looks for. It does not see files in `/tmp` outside a repository, files ignored by Git other than `.env*`, files outside the visible part of the home folder, or agents started by hand in a terminal. Containers and Docker volumes stop the reset of a station without a job, but not the end of a job. It never sees a database outside Docker.

`status` reports a state for each station: `clean`, `cleaning`, `used` or `failed`. A station on hold is `used`, with `held` set to true and the start of the hold in `heldSince`. The log of a background reset is in `journalctl -u altrove-later-NAME`.

## Limits of a station

`MEMORY`, `DISK` and `CPUS` apply when a station is created. The options of `altrove create` come first, then the limits of the last station of the same group. `altrove resize NAME` on your computer changes them later. The new limits apply at once and stay after a reset. The memory of a station that is not free can only grow, because Linux would kill processes to get under a lower limit.

The disk limit does not cover the kept part. `df` inside the station shows the space of the whole node. To see the limit, in bytes, run on the node:

```sh
sudo incus query /1.0/instances/NAME/state | jq .disk.root.total
```

Each station can also use up to 4 GiB of the swap of the node, so a short peak of memory slows it down instead of blocking it.

Limits reserve nothing, so together they can exceed what the node has. If the stations then use all its memory, Linux kills processes.

## Images

`station-base` has Docker, Git, Node.js, pnpm, mise, Claude Code, Codex, the Antigravity CLI and T3. A timer checks every night for newer versions and rebuilds the image only then, or when it is a week old. If a build fails, the old image stays, and `altrove doctor` on your computer says so. See `journalctl -u altrove-image`.

T3 Code is in the kept part of a station, so a new image does not update it: [do that from T3 Code](../docs/stations.md#updates). The version in the image is only for new stations.

A project image adds the [slow installs](../docs/projects.md#slow-installs) of a project. The jobs send its recipe, which the node keeps in `/var/lib/altrove/recipes`. It rebuilds the image at night when `station-base` has changed, and deletes the ones that no job has used for a month. The log is in `journalctl -u altrove-project@IMAGE`, and at night in `journalctl -u altrove-image`.

`image/publish` keeps the previous image as `NAME-previous` and moves the clean stations to the new one.

## Kept part

`image/station-keep` lists what is kept. A copy of each repository is kept too, and so are the caches of npm, pnpm, Yarn, Bun, pip, uv, Cargo, Go, mise and Playwright, unless the image already has something in their folder. When a station is reset and the caches exceed the limit, whole caches are removed, the largest first.

The caches of one job are there for the next one in the same station, including any private package it downloaded. The same goes for the copies of the repositories. Use separate stations for work that must not mix. A reset does not remove something harmful that an agent put in the kept part.

## Isolation

Stations are unprivileged containers. `host/altrove.nft` lets them reach the internet, and the node only for DNS and DHCP. They cannot reach private networks, other stations or services of the node. A timer loads the rules again if another firewall takes them away. Run the installer again if the network interface towards the internet changes its name, or if you install Docker on the node later.

## Remove a station

`altrove remove NAME --confirm NAME` on your computer deletes the container and leaves the kept part in the volume `NAME-keep`. To delete that too, with its sign-ins and conversations, run on the node:

```sh
incus storage volume delete stations NAME-keep
```

There is no copy. Incus refuses while the station still exists.

## Remove everything

This deletes every station with its kept part, and all images:

```sh
incus list -f json | jq -r '.[] | select(.config["user.t3-port"] or (.name | startswith("altrove-build"))) | .name' | xargs -r -n1 incus delete -f
incus storage volume list stations type=custom -f csv -c n | xargs -r -n1 incus storage volume delete stations
incus image list -f json | jq -r '.[] | select(any(.aliases[]?; .name | test("^(station-base|project-)"))) | .fingerprint' | xargs -r -n1 incus image delete
incus profile delete station; incus network delete stbr0; incus storage delete stations
systemctl disable --now altrove-image.timer altrove-rules.timer
rm -rf /usr/local/lib/altrove /etc/altrove /etc/sudoers.d/altrove-gate /etc/systemd/system/incus.service.d/isolation.conf \
  /etc/systemd/system/nftables.service.d/altrove.conf /etc/systemd/system/altrove-image.* /etc/systemd/system/altrove-project@.service /etc/systemd/system/altrove-rules.* /etc/sysctl.d/90-altrove.conf \
  /etc/apt/apt.conf.d/52altrove-incus \
  /var/lib/altrove /var/lib/altrove-gate
systemctl daemon-reload
nft delete table inet altrove
pkill -u altrove-gate; sleep 1   # your computer keeps its connection open for some minutes
userdel altrove-gate
```

The installer may also have added `/swapfile`, with its line in `/etc/fstab`, and `/etc/ssh/sshd_config.d/01-altrove.conf`. If Docker runs on the node, also disable and remove `station-firewall.service`. If ufw is active, `ufw status` shows the rules for `stbr0` to delete. Incus itself stays installed.
