#!/bin/bash
# Runs as root inside the builder: installs the T3 service, then removes every identity from the image.
set -euo pipefail
H=/home/ubuntu
install -m755 /root/station-keep /root/station-trim-caches /usr/local/sbin/
install -D -m644 /root/sshd-station.conf /etc/ssh/sshd_config.d/10-station.conf
install -m755 /root/t3-threads /usr/local/bin/t3-threads
install -m644 /root/station-keep.service /etc/systemd/system/station-keep.service
systemctl enable station-keep.service 2>/dev/null
printf 'DO_NOT_TRACK=1\nT3CODE_LAN=1\nT3CODE_PORT=3774\n' > $H/.t3/service.env; chown ubuntu:ubuntu $H/.t3/service.env
systemctl restart user@1000.service 2>/dev/null || true
u() { sudo -iu ubuntu env XDG_RUNTIME_DIR=/run/user/1000 bash -c "$1"; }
u 't3 service install'
# An image without a working T3 must not replace the one of before.
answers() { curl -fsS -m 3 -o /dev/null http://127.0.0.1:3774/.well-known/t3/environment; }
for _ in $(seq 60); do answers 2>/dev/null && break; sleep 1; done
answers
u 'systemctl --user stop t3code.service'
# AppArmor profiles that let the browsers of T3 and Playwright use their own sandbox. They are loaded
# in the AppArmor namespace of the station and change nothing on the node. A kernel without that restriction, such as
# Debian's, may refuse them and does not need them.
install -m644 /root/station-playwright /etc/apparmor.d/station-playwright
apparmor_parser -r /etc/apparmor.d/station-playwright || echo "AppArmor profile not loaded"
env PATH="$H/.t3/bin:$PATH" t3 browser setup --base-dir $H/.t3 | tail -1

# Without its kept folders T3 would start with a new identity: better not to start at all.
mkdir -p /etc/systemd/system/user@1000.service.d
printf '[Unit]\nRequires=station-keep.service\nAfter=station-keep.service\n' > /etc/systemd/system/user@1000.service.d/station.conf

mkdir -p /opt/station/seed
rm -rf $H/.t3/userdata $H/.t3/usage-host-id $H/.t3/runtime/service-serving.lock*
mv $H/.t3 /opt/station/seed/.t3
mv $H/.config/systemd/user /opt/station/seed/user
rm -rf $H/.claude $H/.claude.json $H/.codex $H/.gemini $H/.config/antigravity $H/.cache $H/.npm $H/.bash_history /root/.npm /root/*.sh /root/station-* /root/sshd-station.conf /root/t3-threads
systemctl stop docker.socket docker containerd; rm -rf /var/lib/docker /var/lib/containerd
apt-get clean; rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*
journalctl --rotate -q; journalctl --vacuum-time=1s -q
: > /etc/machine-id; rm -f /var/lib/dbus/machine-id; ln -s /etc/machine-id /var/lib/dbus/machine-id
