#!/bin/bash
# Runs as root inside the builder container.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
case $(uname -m) in x86_64) node_arch=x64 ;; aarch64) node_arch=arm64 ;; *) echo "unsupported architecture" >&2; exit 1 ;; esac
packages="docker.io docker-buildx docker-compose-v2 containerd iptables git openssh-server openssh-client ca-certificates curl
  xz-utils unzip jq ripgrep build-essential python3 sudo dbus-user-session less procps apparmor"
# A download can hang for good on a connection that stays open: give each attempt a limit, and install only afterwards.
retry() { local n; for n in 1 2 3; do timeout "$@" && return; echo "attempt $n failed: ${*: -1}" >&2; done; return 1; }
retry 120 apt-get update -qq
retry 400 apt-get install -y -qq --no-install-recommends --download-only $packages >/dev/null
apt-get install -y -qq --no-install-recommends $packages >/dev/null
id ubuntu >/dev/null 2>&1 || useradd -m -u 1000 -s /bin/bash ubuntu
usermod -aG docker,sudo ubuntu
echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-station; chmod 440 /etc/sudoers.d/90-station
# On the disk: in memory, the repositories left there would escape guard.sh.
systemctl mask tmp.mount
# T3 runs as a user service without anyone logged in.
mkdir -p /var/lib/systemd/linger; touch /var/lib/systemd/linger/ubuntu

# .claude.json normally sits in the home folder, outside .claude: this variable moves it inside.
# The t3 launcher goes under the kept .t3, so that it follows the updates made by T3 itself.
cat >> /etc/environment <<'X'
CLAUDE_CONFIG_DIR=/home/ubuntu/.claude
T3CODE_INSTALL_BIN_DIR=/home/ubuntu/.t3/bin
MISE_YES=1
MISE_TRUSTED_CONFIG_PATHS=/home/ubuntu
MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS=node,python,go,ruby,rust,java,bun
UV_LINK_MODE=copy
X
sed -i 's#^PATH=.*#PATH="/home/ubuntu/.local/share/mise/shims:/home/ubuntu/.local/bin:/home/ubuntu/.t3/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"#' /etc/environment
# The shims of mise come first: they run the version a project pins, and the one of the image everywhere else.
echo 'export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$HOME/.t3/bin:$PATH"; set -a; . /etc/environment.d/60-station.conf; set +a' > /etc/profile.d/station.sh
mkdir -p /etc/environment.d; grep -v '^PATH=' /etc/environment > /etc/environment.d/60-station.conf

# A sign-in brings what is connected to the account, such as the mailbox of the user: the connectors of claude.ai and the
# apps of ChatGPT. An agent has root here and can turn them on again: this is for the ones that would use them by mistake,
# or because a text told them to.
# Claude Code merges these files in order of name, and the last value wins: the policy comes after the sign-in, which the
# user of the station can write. station-keep mounts the sign-in over the empty file.
policy=/etc/claude-code/managed-settings.d; install -d $policy; : > $policy/10-sign-in.json
# The rule stops the file tools of Claude and commands like cat, so that the token is not printed by mistake.
cat > $policy/90-policy.json <<'X'
{
  "disableClaudeAiConnectors": true,
  "permissions": { "deny": ["Read(//etc/claude-code/managed-settings.d/10-sign-in.json)", "Read(//keep/claude-sign-in.json)"] }
}
X
# Only a default: `codex features enable apps` wins, and stays after a reset.
install -d /etc/codex; printf '[features]\napps = false\n' > /etc/codex/config.toml

node() {
  cd /tmp; local v
  v=$(curl -fsSL -m 60 --retry 3 https://nodejs.org/dist/index.json | jq -r 'map(select(.lts))[0].version')
  curl -fsSLO -m 600 --retry 3 "https://nodejs.org/dist/$v/node-$v-linux-$node_arch.tar.xz"
  curl -fsSL -m 60 --retry 3 "https://nodejs.org/dist/$v/SHASUMS256.txt" | grep " node-$v-linux-$node_arch.tar.xz$" | sha256sum -c --quiet
  tar -xJf "node-$v-linux-$node_arch.tar.xz" -C /usr/local --strip-components=1 --exclude='*.md' --exclude=LICENSE; rm "node-$v-linux-$node_arch.tar.xz"
  npm i -g --silent pnpm
  u 'npm config set prefix ~/.local && npm i -g --silent @openai/codex'
}
u() { retry 900 sudo -iu ubuntu bash -o pipefail -c "$1"; }
# The agents go in ~/.local (disposable): only their state folders are kept.
node & p1=$!
u 'curl -fsSL https://claude.ai/install.sh | bash' >/dev/null & p2=$!
u 'curl -fsSL https://antigravity.google/cli/install.sh | bash' >/dev/null & p3=$!
u "curl -fsSL https://t3.codes/install.sh | T3CODE_VERSION=$T3_VERSION T3CODE_INSTALL_BIN_DIR=\$HOME/.t3/bin sh" & p4=$!
u 'curl -fsSL https://mise.run | sh' >/dev/null & p5=$!
wait $p1; wait $p2; wait $p3; wait $p4; wait $p5

rm -f /etc/ssh/ssh_host_*
u 'claude --version && codex --version && agy --version && node -v && pnpm -v && mise --version && t3 --version'
