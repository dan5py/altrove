#!/bin/bash
# Runs on the station when a job starts, in the background: installs what the project's own files ask for.
#   prepare.sh FOLDER...
# A project can say it better: the scripts of its t3.json marked with "runOnWorktreeCreate" are used instead.
# State: ~/.local/state/altrove/prepare   Log: the same with .log
set -uo pipefail
state=$HOME/.local/state/altrove/prepare log=$HOME/.local/state/altrove/prepare.log
mkdir -p "$(dirname "$state")"
exec >"$log" 2>&1
export CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 DEBIAN_FRONTEND=noninteractive MISE_YES=1
export MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS=node,python,go,ruby,rust,java,bun
failed=0
say() { printf '%s %s\n' "$1" "$2" >"$state"; }
# A shim of mise outlives the job that made it, and only works while a version is set.
have() {
  local at; at=$(type -ap "$1") || return 1
  grep -qv /mise/shims/ <<<"$at" || mise which "$1" >/dev/null 2>&1
}
any() { local file; for file; do [ ! -e "$file" ] || return 0; done; return 1; }
step() {
  say running "$name: $*"
  echo "== $name: $*"
  "$@" </dev/null || { failed=1; echo "== failed: $*"; return 1; }
}
# need COMMAND [TOOL]: gets a missing toolchain from mise. Later jobs find the download, but not the setting that selects it.
need() {
  have "$1" && return
  if have mise; then step mise use -g "${2:-$1}@latest" && eval "$(mise env -s bash)" && have "$1" && return; fi
  failed=1; echo "== $name needs $1, which this station does not have"; return 1
}

# pnpm turns by itself into the version a project pins, but downloads it at every job as a program of 64 MB. The package
# on npm is much smaller up to version 10. It runs on the project's Node: if that is too old, pnpm does it its own way.
# It takes the place of pnpm in the whole station, so only when no other project of the job can need another version.
pinned_pnpm() {
  ((repositories == 1 && ${#parts[@]} == 1)) || return 0
  local version; version=$(jq -r '.packageManager // "" | capture("^pnpm@(?<version>[0-9][^+]*)").version' package.json 2>/dev/null)
  # Outside the project: inside it even --version downloads the pinned one, and npm follows the project's .npmrc.
  [ -n "$version" ] && have npm && [ "$(cd / && pnpm --version 2>/dev/null)" != "$version" ] || return 0
  say running "$name: npm install -g pnpm@$version"
  echo "== $name: npm install -g pnpm@$version"
  (cd / && npm install -g --silent "pnpm@$version" </dev/null && pnpm --version || npm uninstall -g --silent pnpm)
}

node_packages() {
  if [ -f pnpm-lock.yaml ]; then need pnpm && step pnpm install --frozen-lockfile --prefer-offline
  elif [ -f yarn.lock ]; then
    have yarn || { step npm install -g --silent corepack && step corepack enable --install-directory "$HOME/.local/bin"; }
    if grep -q '^# yarn lockfile v1' yarn.lock; then step yarn install --frozen-lockfile; else step yarn install --immutable; fi
  elif any bun.lock bun.lockb; then need bun && step bun install --frozen-lockfile
  elif [ -f package-lock.json ]; then [ node_modules/.package-lock.json -nt package-lock.json ] || step npm ci --prefer-offline
  fi
}

python_packages() {
  if [ -f uv.lock ]; then need uv && step uv sync --frozen
  elif [ -f poetry.lock ]; then need uv && step uvx poetry install --no-interaction
  elif [ -f Pipfile.lock ]; then need uv && step uvx pipenv sync --dev
  elif [ -f requirements.txt ]; then
    # uv makes Git ignore the folder.
    need uv && step uv venv --allow-existing .venv && step uv pip install --python .venv -r requirements.txt
  fi
}

# Every one has to work, and any of them can have several lines.
own_script() {
  [ -f t3.json ] || return 0
  jq -r '[.scripts[]? | select(.runOnWorktreeCreate) | .command | "(\(.)\n)"] | join(" &&\n")' t3.json
}

VERSIONS=(mise.toml .mise.toml .config/mise.toml .tool-versions .nvmrc .node-version .python-version .go-version .ruby-version
  .bun-version rust-toolchain.toml)
LOCKFILES=(pnpm-lock.yaml yarn.lock bun.lock bun.lockb package-lock.json uv.lock poetry.lock Pipfile.lock requirements.txt
  Cargo.lock go.mod composer.lock Gemfile.lock)

setup() {
  local own
  # mise also reads the files of the folders above.
  if have mise && { any "${VERSIONS[@]}" || (cd "$folder" && any "${VERSIONS[@]}"); }; then
    step mise trust --quiet; step mise install --quiet
    eval "$(mise env -s bash)"
  fi
  pinned_pnpm
  own=$(own_script) || { failed=1; echo "== $name: t3.json cannot be read"; return 1; }
  if [ -n "$own" ]; then step bash -c "$own"; return; fi
  node_packages
  python_packages
  [ ! -f Cargo.lock ] || { need cargo rust && step cargo fetch --locked; }
  [ ! -f go.mod ] || { need go && step go mod download; }
  [ ! -f composer.lock ] || { need composer && step composer install --no-interaction; }
  [ ! -f Gemfile.lock ] || { need bundle ruby && step bundle install; }
}

repositories=$#
for folder in "$@"; do
  cd "$folder" || { failed=1; continue; }
  # Without anything to install at the top, the parts of the project are one or two folders down.
  parts=(.)
  if ! any "${LOCKFILES[@]}" && own=$(own_script) && [ -z "$own" ]; then
    mapfile -t parts < <(git -c core.quotePath=false ls-files -- "${LOCKFILES[@]/#/:(glob)*/}" "${LOCKFILES[@]/#/:(glob)*/*/}" | xargs -r -d '\n' dirname | sort -u)
    # The tool versions at the top count also with nothing else to install.
    ((${#parts[@]})) || parts=(.)
  fi
  for part in "${parts[@]}"; do
    name=$(basename "$folder"); [ "$part" = . ] || name+=/$part
    (cd "$folder/$part" && setup; exit $failed) || failed=1
  done
done
if ((failed)); then say failed "see $log"; else say done ''; fi
