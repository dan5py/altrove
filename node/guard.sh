#!/bin/bash
# Runs inside a station, as root. Prints one line for each piece of work that a reset would destroy
# and exits 1 if there is any; otherwise prints "clean". "On a remote" means as of the last fetch or push.
#
# KEPT has one line for each repository that the Mac says it holds in full: folder, snapshot, fingerprint of the branches.
# It is believed only if the repository is still in that exact state. Stashes and .env files still count.
#
# FREE is set if no job has the station. Then Docker counts too: somebody can be working there by hand, also with
# `altrove hold`.
set -uo pipefail
U=ubuntu H=/home/ubuntu
RESET=$(stat -c %Y /etc/machine-id)  # the system gets it at the first start after a reset
found=()  # in memory: a finding must not get lost because the disk is full
say() { local l="  ${*//[[:cntrl:]]/?}"; found+=("${l:0:500}"); }
g() { timeout 60 setpriv --reuid=$U --regid=$U --init-groups env HOME=$H GIT_OPTIONAL_LOCKS=0 git -c safe.directory='*' -c core.fsmonitor=false -C "$repo" "$@" </dev/null; }

# Nothing below may read stdin: it is this script, or the list of repositories, and a repository would be skipped.

# 1. Git repositories and worktrees anywhere on the disposable disk (/keep and its mounts are other devices), except in
# caches and in the copies of an index that T3 leaves in /tmp after a turn. The same search collects the .env files: asking
# Git for them would walk through every node_modules.
repos=() envs=()
while IFS= read -r -d '' path; do
  case $path in stopped) say "search for repos did not finish" ;; */.git) repos+=("${path%/.git}") ;; *) envs+=("$path") ;; esac
# 1 is a file that went away meanwhile, or could not be read.
done < <(find / -xdev \( -path /usr -o -path /proc -o -path /sys -o -path /run -o -path /var/lib/docker -o -path /var/lib/containerd -o -path $H/.t3 \
  -o -path '/tmp/t3code-review-indexes-*' -o -path $H/.cache -o -path $H/.local/share/pnpm -o -name node_modules \) -prune -o -name .git -print0 -prune -o -name '.env*' ! -type d -print0 2>/dev/null || [ $? = 1 ] || printf 'stopped\0')

check_repo() {
  local st n r url path folder snapshot heads state kept= args=() headrefs=(--branches) commits changed=() f other owner h
  while read -r folder snapshot heads; do
    [ "$repo" = "$folder" ] || continue
    state=$(sudo -iu $U timeout 60 /usr/local/bin/node --disable-warning=ExperimentalWarning $H/.local/share/altrove/handoff/state.ts "$repo" "$snapshot" 2>/dev/null </dev/null)
    # Some versions of state.ts print the folder first.
    [ "${state#"$repo "}" != "$snapshot $heads" ] || kept=1
  done <<<"${KEPT:-}"
  if ! st=$(g status --porcelain --untracked-files=all 2>/dev/null); then say "cannot read repo: $repo"; return; fi
  # Through a pipe: with a full disk a here-document would be empty.
  n=$(printf '%s' "$st" | grep -c .) && [ -z "$kept" ] && say "uncommitted files ($n): $repo"
  # A remote that is a folder on this same disk would disappear too.
  while read -r r; do
    url=$(g remote get-url "$r" 2>/dev/null); path=${url#file://}
    case $path in /keep/*) ;; /*|.*) continue ;; esac
    args+=("--remotes=$r")
  done < <(g remote 2>/dev/null)
  g rev-parse -q --verify HEAD >/dev/null 2>&1 && headrefs+=(HEAD)
  if ! commits=$(g log --format=%h "${headrefs[@]}" --not "${args[@]}" 2>/dev/null); then say "cannot compare with remote: $repo"; return; fi
  n=$(printf '%s' "$commits" | grep -c .) && [ -z "$kept" ] && say "commits not on a remote ($n): $repo"
  # Tags of a clone can be on commits that no branch has, so only the commits made after the last reset count.
  if ! commits=$(g log --format=%h --tags --since="@$RESET" --not "${headrefs[@]}" "${args[@]}" 2>/dev/null); then say "cannot read the tags: $repo"; fi
  n=$(printf '%s' "$commits" | grep -c .) && say "commits that only a tag has ($n): $repo"
  if ! st=$(g stash list 2>/dev/null); then say "cannot read the stashes: $repo"; fi
  n=$(printf '%s' "$st" | grep -c .) && say "stashes ($n): $repo"
  # Ignored .env files, unless the image already had one with the same name and content. Names only.
  for f in "${envs[@]}"; do
    owner=
    for other in "${repos[@]}"; do [[ $f == "$other"/* && ${#other} -gt ${#owner} ]] && owner=$other; done
    [ "$owner" = "$repo" ] || continue
    g check-ignore -q -- "$f" 2>/dev/null
    case $? in 0) ;; 1) continue ;; *) say "cannot check ${f#"$repo"/}: $repo"; continue ;; esac
    h=$(sha256sum < "$f" 2>/dev/null | cut -d' ' -f1)
    grep -qxF -- "${h:-unreadable} $(basename "$f")" /opt/station/env-manifest 2>/dev/null || changed+=("${f#"$repo"/}")
  done
  [ ${#changed[@]} = 0 ] || say "new or changed .env files (${changed[*]}): $repo"
}
# Eight at a time. Each one ends with the word "checked", so that one that stops halfway is noticed.
checked=0
while IFS= read -r l; do
  if [ "$l" = checked ]; then checked=$((checked + 1)); else found+=("$l"); fi
done < <(n=0; for repo in "${repos[@]}"; do (found=(); check_repo; printf '%s\n' "${found[@]}" checked) & n=$((n + 1)); [ $((n % 8)) != 0 ] || wait; done; wait)
[ "$checked" = "${#repos[@]}" ] || say "check of a repo did not finish"

# 2. Files outside any repository: T3 folders and everything visible in the home folder. Kept caches
# are other mounts, and what go downloads and installs is not work.
for top in /var/lib/station/t3/scratch /var/lib/station/t3/projects /var/lib/station/t3/worktrees "$H"/*; do
  [ -e "$top" ] || continue
  files=$(find "$top" -xdev \( -path $H/go/bin -o -path $H/go/pkg \) -prune -o -type d -exec test -e '{}/.git' \; -prune -o ! -type d -print 2>/dev/null) || say "cannot read everything in: $top"
  n=$(printf '%s' "$files" | grep -c .) && say "files outside a repo ($n): $top"
done

# 3. Containers and volumes that did not come with the image. From their files, because a project image can have Docker
# turned off.
if [ -n "${FREE:-}" ]; then
  docker=/var/lib/docker
  mine=$(
    for config in $docker/containers/*/config.v2.json; do
      [ -e "$config" ] || continue
      # One that cannot be read counts, with its id.
      name=$(jq -er '.Name | ltrimstr("/")' "$config") && created=$(jq -er .Created "$config") && created=$(date -d "$created" +%s) ||
        { basename "${config%/*}"; continue; }
      [ "$created" -lt "$RESET" ] || echo "$name"
    done
    [ ! -d $docker/volumes ] || find $docker/volumes -mindepth 1 -maxdepth 1 -type d -newer /etc/machine-id -printf '%f\n'
  ) || say "cannot read what Docker holds"
  [ -z "$mine" ] || say "containers or volumes in Docker, made without a job: ${mine//$'\n'/, }"
fi

# Only the first lines are printed, and this must be one of them.
first() { say "$@"; found=("${found[@]: -1}" "${found[@]:0:${#found[@]}-1}"); }

# 4. These images run T3. Check all workspaces again just before reset, even after a successful exchange, and after the
# slow checks above.
if ! threads=$(sudo -iu "$U" timeout 45 t3-threads </dev/null 2>/dev/null) ||
   ! jq -se 'length == 1 and (.[0] | type == "array" and all(.[];
     (.title | type == "string") and (.turn | IN("running", "queued", "none"))))' >/dev/null 2>&1 <<<"$threads"; then
  first "cannot tell whether T3 Code is idle"
elif ! jq -e 'all(.[]; .turn == "none")' >/dev/null <<<"$threads"; then
  first "an agent is working or has queued messages in T3 Code"
fi

t=${#found[@]}
[ "$t" -gt 0 ] || { echo clean; exit 0; }
printf '%s\n' "${found[@]:0:15}"; [ "$t" -le 15 ] || echo "  ... and $((t - 15)) more"
exit 1
