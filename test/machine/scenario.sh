#!/bin/bash
# What a new user does, from the installation of the package to the removal of the node. Run by run.ts in a container:
#   scenario.sh PACKAGE
set -euo pipefail
failed=   # a check that fails does not stop the others: starting again takes minutes
step() { printf '\n== %s\n' "$*"; }
check() { local what=$1; shift; if "$@" >/tmp/out 2>&1; then echo "ok    $what"; else echo "FAIL  $what"; tail -n 20 /tmp/out; failed=1; fi; }
refuses() { local what=$1 code=$2; shift 2; if "$@" --json >/tmp/answer 2>&1; then echo "FAIL  $what: it did not refuse"; failed=1; return; fi; check "$what" grep "\"$code\"" /tmp/answer; }
# Not with curl, which fails also when an SSH server answers.
opens() { ssh "$1" "timeout 5 bash -c '</dev/tcp/$2/$3'"; }
blocked() { ! opens "$@"; }
emptied() {
  for _ in $(seq 240); do
    if altrove list --json >/tmp/list && ! grep -q '"emptying"' /tmp/list; then return 0; fi
    sleep 0.5
  done
  echo "FAIL  station did not finish emptying"; cat /tmp/list; failed=1; return 1
}

step "The computer of the user"
mkdir -p ~/.ssh; cp /box/ssh-config ~/.ssh/config; cp /box/key ~/.ssh/key; chmod 600 ~/.ssh/*
git config --global user.name Me; git config --global user.email me@example.com; git config --global init.defaultBranch main
check "npm installs the package" npm install --silent --global "$1"
altrove --version
package=$(npm root --global)/altrove
if [ -r /box/base-image-url ]; then
  base_url=$(cat /box/base-image-url)
  # Replace only image/build in the installed package so node add still runs its real install path.
  cat > "$package/node/image/build" <<EOF
#!/bin/bash
set -euo pipefail
here=\$(dirname "\$(readlink -f "\$0")")
[ \$EUID = 0 ] || exec sudo --preserve-env=STATION_IMAGE "\$here/build" "\$@"
export HOME=/root
IMAGE=\${STATION_IMAGE:-station-base}
incus() { command incus "\$@" </dev/null; }
install -d -m 700 /run/altrove; exec 9>/run/altrove/.image.lock; flock -n 9 || { echo "build: another build is running" >&2; exit 1; }
pending=/var/lib/altrove/\$IMAGE.pending
install -d /var/lib/altrove; touch "\$pending"
if [ "\${1:-}" = --if-changed ] && incus query "/1.0/images/aliases/\$IMAGE" >/dev/null 2>&1; then
  rm "\$pending"; echo "nothing newer: \$IMAGE stays as it is"; exit 0
fi
tmp=\$(mktemp -d); trap 'rm -rf "\$tmp"' EXIT
curl -fsSL -o "\$tmp/base" "$base_url"
incus image import "\$tmp/base" --alias "\$IMAGE" --reuse
rm "\$pending"
EOF
  chmod 755 "$package/node/image/build"
fi

step "A machine becomes a node"
started=$SECONDS; altrove node add home machine; echo "$((SECONDS - started)) s"
check "a second time changes nothing" altrove update
check "it reports its version" bash -c 'ssh -i ~/.ssh/id_ed25519_altrove_nodes altrove-home status | grep "\"version\":\"$(altrove --version)\""'
check "it has swap and the rules" ssh machine 'sudo swapon --show | grep -q . && sudo nft list table inet altrove'
if [ -r /box/export-base-url ]; then
  started=$SECONDS
  check "export station-base" ssh machine sudo bash -euo pipefail -s "$(cat /box/export-base-url)" <<'EOF'
url=$1
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
incus image export station-base "$tmp/base" >/dev/null
set -- "$tmp"/base*
[ $# = 1 ]
curl -fsS -T "$1" "$url"
EOF
  echo "$((SECONDS - started)) s"
fi

step "Stations"
started=$SECONDS; check "create" altrove create lab-1 --memory 2 --disk 15 --cpus 2 --no-link; echo "$((SECONDS - started)) s"
check "a second one like it" altrove create lab-2 --no-link
if [ -n "${PROFILE:-}" ]; then
  echo "[profile] create lab-1/lab-2 systemd timings:"
  for st in lab-1 lab-2; do
    echo "[profile] --- $st ---"
    ssh "$st" 'systemd-analyze time; systemd-analyze blame | head -n 10; journalctl -u station-keep.service -o short-precise --no-pager; journalctl --user -u t3code.service -o short-precise --no-pager | head -n 10' || true
  done
fi
check "it has the same limits" bash -c 'altrove list --resources --json | tr -d " \n" | grep -q "\"name\":\"lab-2\".*\"cpus\":\"2\",\"memory\":\"2GiB\",\"disk\":\"15GiB\""'
check "resize" altrove resize lab-1 --memory 3 --cpus 3
check "Docker works inside" ssh lab-1 'docker run --rm hello-world'
check "the agents are there" ssh lab-1 'bash -lc "claude --version && codex --version && t3 --version"'
check "the connectors of claude.ai are off" ssh lab-1 'jq -e .disableClaudeAiConnectors /etc/claude-code/managed-settings.json'
check "the apps of ChatGPT are off" ssh lab-1 'codex features list | grep -E "^apps .*false"'
check "it reaches the internet" ssh lab-1 'curl -fsS -m 20 -o /dev/null https://example.com'
network=10.0.2.2 port=$(cat /box/network-port)   # this computer, as the machine sees it
check "the machine reaches its network" opens machine $network "$port"
check "a station does not" blocked lab-1 $network "$port"
check "it does not reach the machine" blocked lab-1 10.0.2.15 22
other=$(ssh lab-2 ip -4 -o address show eth0 | awk '{ print $4 }' | cut -d/ -f1)
check "it cannot take the address of the other one" ssh lab-1 "sudo ip addr add $other/24 dev eth0 && ! curl -sS -m 5 -o /dev/null --interface $other https://example.com"
ssh lab-1 "sudo ip addr del $other/24 dev eth0" || true
ssh lab-2 sudo systemd-run --quiet python3 -m http.server 8000
for _ in $(seq 25); do opens lab-2 "$other" 8000 2>/dev/null && break; sleep 0.2; done
check "the other station listens" opens lab-2 "$other" 8000
check "it does not reach the other station" blocked lab-1 "$other" 8000

step "A job"
git init -q --bare /tmp/remote.git; git init -q ~/app; cd ~/app; git remote add origin /tmp/remote.git
mkdir station; echo '{ "rules": "station/rules.md", "image": "station" }' > .altrove.json
echo '- A rule of the project.' > station/rules.md; echo 'echo made | sudo tee /opt/made' > station/setup.sh; echo 'cp /opt/made /tmp/job' > station/job.sh
echo one > file; git add .; git commit -qm one; git push -q origin main; git remote set-head origin main
started=$SECONDS; check "the first one makes the image" altrove job feat/one --on lab-1; echo "$((SECONDS - started)) s"
if [ -n "${PROFILE:-}" ]; then
  echo "[profile] build-project journal:"
  ssh machine 'sudo journalctl -u altrove-project@project-app.service -o short-precise --no-pager' || true
fi
cd ~/app.lab-1
check "the image, the script and the rules are there" altrove run 'cat /opt/made /tmp/job && grep -q "A rule of the project" ~/.codex/AGENTS.md'
altrove run 'echo from the station > theirs'; echo from here > mine
check "sync" altrove sync
check "both sides have both files" bash -c 'cat theirs && altrove run cat mine'
refuses "it does not end with work that is not committed" UNCOMMITTED_CHANGES altrove done
git add .; git commit -qm two; altrove run 'touch ~/notes; sudo touch /opt/left; docker volume create left'
refuses "nor with files outside the project" WORK_ON_STATION altrove done
altrove run 'rm ~/notes; git init -q /tmp/try; git -C /tmp/try -c user.name=a -c user.email=a@b commit -q --allow-empty -m a'
refuses "nor with a repository in /tmp" WORK_ON_STATION altrove done
altrove run 'rm -r /tmp/try'
altrove run 'sleep 300' & running=$!
for _ in $(seq 100); do [ -n "$(ls -A ~/.local/state/altrove/running 2>/dev/null)" ] && break; sleep 0.1; done
refuses "nor with a command still open" COMMAND_RUNNING altrove done
kill $running; wait $running 2>/dev/null || true
check "done" altrove done
cd ~/app
emptied
check "the work is here" git cat-file -e feat/one:theirs
check "the station is empty again" ssh lab-1 '! ls /opt/left 2>/dev/null && ! docker volume inspect left 2>/dev/null'
started=$SECONDS; check "the next job starts at once" altrove job feat/two --on lab-1; echo "$((SECONDS - started)) s"
check "done" altrove done lab-1
emptied

step "Work without a job"
ssh lab-1 'docker volume create mine' >/dev/null
check "a job takes the other station" altrove job feat/three --on lab
check "the first one is as it was" bash -c 'cd ~/app.lab-2 && ssh lab-1 docker volume inspect mine'
refuses "nor can it be removed" ORDER_REFUSED altrove remove lab-1 --confirm lab-1
check "hold" altrove hold lab-1
check "the list shows it" bash -c 'altrove list --json | grep -q "\"held\""'
refuses "no job takes it by name" STATION_HELD bash -c 'cd ~/app && altrove job feat/four --on lab-1 "$@"' -
refuses "it cannot be removed" ORDER_REFUSED altrove remove lab-1 --confirm lab-1
refuses "a station with a job cannot be on hold" HAS_JOB altrove hold lab-2
refuses "nor can the node be asked for it" "Station lab-2 is not free (state: used)" bash -c 'ssh -i ~/.ssh/id_ed25519_altrove_nodes altrove-home hold lab-2' -
refuses "it is not freed with a volume in it" WORK_ON_STATION altrove done lab-1
check "the volume is there" ssh lab-1 docker volume inspect mine
ssh lab-1 'docker volume rm mine; sudo touch /opt/left' >/dev/null
check "done frees it" altrove done lab-1
emptied
check "it is empty and free again" bash -c 'ssh lab-1 "! ls /opt/left" && ! grep -q "\"held\"" /tmp/list'
ssh lab-2 'docker volume create of-the-job' >/dev/null
check "what a job leaves in Docker does not stop its end" altrove done lab-2
emptied

step "Another computer"
useradd -m -s /bin/bash other; mkdir ~other/.ssh; cp ~/.ssh/config ~/.ssh/key ~other/.ssh/; chown -R other: ~other/.ssh; chmod 700 ~other/.ssh
other() { su - other -c "export PATH=$PATH; $*"; }   # SSH takes the home folder from the system, not from HOME
both_list() { local list; for list in "$(altrove list --json)" "$(other altrove list --json)"; do grep -q '"silent": \[\]' <<<"$list" && grep -q '"lab-1"' <<<"$list" && grep -q '"lab-2"' <<<"$list" || { echo "$list"; return 1; }; done; }
altrove stop lab-2 >/dev/null
ssh -o ControlPath=none lab-1 'until [ -e /tmp/end ]; do sleep 0.2; done; echo still here' >/tmp/open & open=$!
refuses "it cannot move the stations to another address" NOT_INSTALLED other altrove node add home machine --address 10.0.2.15
check "it can add the node" other altrove node add home machine
ssh lab-1 touch /tmp/end; wait $open || true; check "the open connections go on" grep "still here" /tmp/open
check "both give orders" both_list
check "the first one still enters the stations" ssh -o ControlPath=none lab-1 true
check "the other one links a station, and enters it" other "altrove link lab-1 --show && ssh lab-1 true"
check "also one that was off" other "altrove start lab-2 && altrove link lab-2 --show && ssh lab-2 true"
other altrove hold lab-2 >/dev/null
check "what one holds the other one sees, and can free" bash -c 'altrove list --json | grep "\"held\"" && altrove done lab-2'
emptied
other "git config --global user.name Other; git config --global user.email o@example.com; git config --global safe.directory '*'; git clone -q /tmp/remote.git app"
check "a job of the other one" other "cd app && altrove job feat/other --on lab-2 && cd ../app.lab-2 && altrove run 'cat /opt/made'"
check "the first one sees that the station is taken" bash -c 'altrove list --json | grep "\"unassigned\""'
check "it ends" other altrove done lab-2
emptied
# Inside the machine: the network of QEMU refuses many of the connections that open together.
ssh machine 'for n in 1 2; do sudo SSH_ORIGINAL_COMMAND="reset lab-1 - free" /usr/local/lib/altrove/gate & done; wait' >/tmp/race 2>&1 || true
check "one of two jobs gets the station" bash -c 'cat /tmp/race; [ "$(grep -c "\"state\":\"used\"" /tmp/race) $(grep -c "just taken by another computer" /tmp/race)" = "1 1" ]'
ssh altrove-home reset lab-1 - later >/dev/null; emptied

step "Another version"
become() { npm pkg set version="$1" --prefix "$package"; }
updated() { altrove update --json | node -p 'JSON.parse(fs.readFileSync(0)).parts.find(({ what }) => what == "node home").state'; }
is() { local found; found=$("${@:2}") || true; [ "$found" = "$1" ] || { echo "$found"; return 1; }; }
ssh machine 'sudo rm /usr/local/lib/altrove/version'   # as from before it was there
become 0.2.0; echo '# newer' >> "$package/node/guard.sh"
check "a node takes a newer version" is updated updated
check "and remembers it" is 0.2.0 ssh machine cat /usr/local/lib/altrove/version
become 0.1.0; sed -i '$d' "$package/node/guard.sh"
check "an older one leaves it" is newer updated
check "the doctor says it" bash -c '! altrove doctor >/tmp/doctor; grep "newer (0.2.0, here 0.1.0)" /tmp/doctor'
refuses "nor can node add replace it" NOT_INSTALLED altrove node add home
check "it still has the newer scripts" is '# newer' ssh machine tail -n 1 /usr/local/lib/altrove/guard.sh
become 0.3.0; check "a newer one replaces it" is updated updated
ssh -o ControlPath=none machine 'sudo rm -f /tmp/locked /tmp/unlock && sudo flock /run/altrove/.install.lock bash -c "touch /tmp/locked; for _ in \$(seq 200); do [ -e /tmp/unlock ] && exit; sleep 0.1; done"' &
locker=$!
for _ in $(seq 50); do ssh machine '[ -e /tmp/locked ]' && break; sleep 0.1; done
altrove node add home >/tmp/wait-install 2>&1 & waiter=$!
for _ in $(seq 100); do grep -q "Waiting for the installation" /tmp/wait-install 2>/dev/null && break; sleep 0.1; done
ssh machine 'sudo touch /tmp/unlock'
wait $waiter && waited=0 || waited=$?
wait $locker || true
check "an installation waits for the one of another computer" bash -c "cat /tmp/wait-install; [ $waited -eq 0 ] && grep -q 'Waiting for the installation' /tmp/wait-install"
other altrove node add home >/tmp/add 2>&1 & adding=$!; sleep 1
check "two computers can install at the same time" altrove node add home
wait $adding && added=0 || added=$?
check "and the other one too" bash -c "cat /tmp/add; exit $added"
check "the keys of both are there" is "2 2" bash -c 'echo $(ssh machine "sudo grep -c . /var/lib/altrove-gate/.ssh/authorized_keys /etc/altrove/mac.pub" | cut -d: -f2)'
check "and both go on" both_list

step "An update of Incus"
ssh lab-2 'rm -f /tmp/end; nohup sleep 987 >/dev/null 2>&1 &'
ssh -o ControlPath=none lab-2 'until [ -e /tmp/end ]; do sleep 0.2; done; echo still here' >/tmp/open & open=$!
ssh machine 'sudo apt-get install -qy --reinstall incus-base' >/dev/null 2>&1
check "what runs in the stations goes on" ssh lab-2 'pgrep -f "sleep 987"'
ssh lab-2 touch /tmp/end
wait $open || true; check "and so do the open connections" grep "still here" /tmp/open
check "T3 Code answers" altrove create lab-2 --no-link

step "The doctor"
ssh machine 'sudo touch /run/reboot-required'
check "it says that an update waits for a restart" bash -c '! altrove doctor >/tmp/doctor; grep "restart needed" /tmp/doctor'

step "Another firewall"
check "the rules are there as soon as it starts again" ssh machine 'sudo systemctl restart nftables && sudo nft list table inet altrove'
ssh machine 'sudo nft flush ruleset'
check "the rules come back by themselves" ssh machine 'for _ in $(seq 40); do sudo nft list table inet altrove >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'
check "the stations are still isolated" blocked lab-2 10.0.2.15 22

step "After a restart of the machine"
boot=$(ssh machine cat /proc/sys/kernel/random/boot_id)
reboot_t0=$SECONDS
ssh machine 'sudo reboot' || true
for host in machine altrove-home lab-1 lab-2; do ssh -O exit "$host" 2>/dev/null || true; done
for _ in $(seq 120); do
  now=$(ssh -o ConnectTimeout=2 machine cat /proc/sys/kernel/random/boot_id 2>/dev/null || true)
  [ -n "$now" ] && [ "$now" != "$boot" ] && break
  sleep 1
done
[ -z "${PROFILE:-}" ] || echo "[profile] reboot: ssh back in $((SECONDS - reboot_t0))s"
both_running() {
  [ "$(altrove list --json 2>/dev/null | node -p 'JSON.parse(fs.readFileSync(0)).stations.filter((station) => station.running).length' 2>/dev/null)" = 2 ]
}
for _ in $(seq 60); do both_running && break; sleep 1; done
[ -z "${PROFILE:-}" ] || echo "[profile] reboot: both running in $((SECONDS - reboot_t0))s"
check "both stations start again" both_running
for station in lab-1 lab-2; do
  for _ in $(seq 60); do
    ssh -o ConnectTimeout=2 "$station" 'curl -fsS -m 2 -o /dev/null http://127.0.0.1:3774/.well-known/t3/environment' 2>/dev/null && break
    sleep 1
  done
  [ -z "${PROFILE:-}" ] || echo "[profile] reboot: $station t3 ready in $((SECONDS - reboot_t0))s"
done
check "the stations are back" ssh lab-2 'docker info'
check "and still isolated" blocked lab-2 10.0.2.15 22

if [ -n "${PROFILE:-}" ]; then
  echo "[profile] === Compression (zstd vs lz4), scan-secrets, and reset breakdown ==="
  ssh machine sudo bash -euo pipefail <<'PROF'
incus() { command incus "$@" </dev/null; }
export DEBIAN_FRONTEND=noninteractive
apt-get install -yq --no-install-recommends lz4 >/dev/null 2>&1 || echo "[profile] lz4 install failed"
echo "[profile] which lz4: $(command -v lz4 || echo MISSING)"

bench_pub() {
  local box=$1 label=$2 alg=$3
  local alias="prof-${label}-${alg}"
  local t0 t1 t2 size launch_ok
  t0=$(date +%s%3N)
  if ! incus publish "$box" --alias "$alias" --reuse --compression "$alg" >/dev/null 2>&1; then
    echo "[profile] PUBLISH label=$label alg=$alg FAILED"
    return 0
  fi
  t1=$(date +%s%3N)
  size=$(incus image list "$alias" -f json | jq -r '.[0].size')
  launch_ok=FAIL
  if incus init "$alias" "prof-inst-${alg}" -p station >/dev/null 2>&1; then
    t2=$(date +%s%3N)
    launch_ok="OK unpack_ms=$((t2 - t1))"
    incus delete -f "prof-inst-${alg}" >/dev/null
  fi
  echo "[profile] PUBLISH label=$label alg=$alg publish_ms=$((t1 - t0)) size_bytes=$size init=$launch_ok"
  incus image delete "$alias" >/dev/null
}

# station-base publish + cold unpack
incus init station-base prof-base -p station >/dev/null
bench_pub prof-base station-base zstd
bench_pub prof-base station-base lz4
incus delete -f prof-base >/dev/null

# project-app build steps + scan-secrets + publish + cold unpack
t0=$(date +%s%3N)
incus launch station-base prof-proj -p station -c security.nesting=true -c limits.cpu=4 -c limits.memory=6GiB -d root,size=20GiB >/dev/null
t1=$(date +%s%3N)
for _ in $(seq 60); do incus exec prof-proj -- timeout 3 bash -c '</dev/tcp/github.com/443' 2>/dev/null && break; sleep 1; done
t2=$(date +%s%3N)
command incus exec prof-proj -- bash -s < /usr/local/lib/altrove/image/scan-secrets >/dev/null
t3=$(date +%s%3N)
incus stop prof-proj >/dev/null
t4=$(date +%s%3N)
echo "[profile] BUILD-PROJECT launch_ms=$((t1 - t0)) net_ms=$((t2 - t1)) scan_ms=$((t3 - t2)) stop_ms=$((t4 - t3))"
bench_pub prof-proj project-app zstd
bench_pub prof-proj project-app lz4
incus delete -f prof-proj >/dev/null

# Reset breakdown on a clean container (prof-reset)
incus init project-app prof-reset -p station -c security.nesting=true -c limits.cpu=4 -c limits.memory=2GiB >/dev/null
incus storage volume create stations prof-reset-keep size=10GiB >/dev/null
incus config device add prof-reset keep disk pool=stations source=prof-reset-keep path=/keep >/dev/null
t0=$(date +%s%3N)
incus start prof-reset >/dev/null
for _ in $(seq 300); do incus exec prof-reset -- curl -fsS -m 2 -o /dev/null http://127.0.0.1:3774/.well-known/t3/environment 2>/dev/null && break; sleep 0.2; done
t1=$(date +%s%3N)
echo "[profile] FIRST-START (copy seed + t3) total_ms=$((t1 - t0))"
r0=$(date +%s%3N)
command incus exec prof-reset -- bash -s < /usr/local/lib/altrove/guard.sh >/dev/null
r1=$(date +%s%3N)
incus stop prof-reset --timeout 90 >/dev/null
r2=$(date +%s%3N)
incus rebuild project-app prof-reset >/dev/null
r3=$(date +%s%3N)
incus start prof-reset >/dev/null
r4=$(date +%s%3N)
for _ in $(seq 300); do incus exec prof-reset -- curl -fsS -m 2 -o /dev/null http://127.0.0.1:3774/.well-known/t3/environment 2>/dev/null && break; sleep 0.2; done
r5=$(date +%s%3N)
incus exec prof-reset -- station-trim-caches 10 >/dev/null
r6=$(date +%s%3N)
command incus exec prof-reset -- bash -s < /usr/local/lib/altrove/guard.sh >/dev/null
r7=$(date +%s%3N)
echo "[profile] RESET guard1_ms=$((r1 - r0)) stop_ms=$((r2 - r1)) rebuild_ms=$((r3 - r2)) start_ms=$((r4 - r3)) wait_t3_ms=$((r5 - r4)) trim_ms=$((r6 - r5)) guard2_ms=$((r7 - r6)) total_ms=$((r7 - r0))"
incus delete -f prof-reset >/dev/null
incus storage volume delete stations prof-reset-keep >/dev/null
PROF
fi

step "Goodbye"
refuses "a node with stations stays" HAS_STATIONS altrove node remove home
for station in lab-1 lab-2; do check "remove $station" altrove remove $station --confirm $station; done
check "node remove" altrove node remove home
sed -n '/^## Remove everything/,$p' "$(npm root --global)/altrove/node/README.md" | sed -n '/^```sh/,/^```$/p' | sed '/^```/d' > /tmp/remove.sh
check "the documentation cleans the machine" ssh machine 'sudo bash' < /tmp/remove.sh
check "nothing is left" ssh machine '! id altrove-gate 2>/dev/null && ! ls /usr/local/lib/altrove /etc/altrove 2>/dev/null && [ -z "$(sudo incus list -f csv; sudo incus storage list -f csv)" ]'
[ -z "$failed" ] || exit 1
echo; echo "The whole scenario works"
