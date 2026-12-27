#!/bin/bash
# Installs a package of Altrove for the whole computer in the ways that the README lists, each in an empty home folder:
#   test/install.sh altrove-0.0.0-development.tgz
# Needs Node.js, npm and pnpm. It gets Yarn 1 and Bun by itself.
set -euo pipefail
package=$(realpath "$1") version=$(tar -xzOf "$1" package/package.json | node -p 'JSON.parse(fs.readFileSync(0)).version')
box=$(mktemp -d); trap 'rm -rf "$box"' EXIT
npm install --silent --prefix "$box/tools" yarn@1 bun@1
tools=$box/tools/node_modules/.bin

check() {
  local name=$1 folder=$2; shift 2
  local home=$box/$name; mkdir -p "$home"
  # Without the settings of whoever runs this, which can point to another folder or registry.
  local clean=(env -i HOME="$home" PNPM_HOME="$home/pnpm" npm_config_prefix="$home/npm" PATH="$home/$folder:$tools:$PATH")
  # Not from the folder of a project, whose own settings would count.
  (cd "$home" && "${clean[@]}" "$@") >"$home/log" 2>&1 || { cat "$home/log"; echo "FAIL  $name does not install it"; return 1; }
  [ "$("${clean[@]}" "$home/$folder/altrove" --version)" = "$version" ] || { echo "FAIL  $name installs it, but it does not run"; return 1; }
  echo "ok    $name"
}

jobs=()
check npm npm/bin npm install --global "$package" & jobs+=($!)
check pnpm pnpm/bin pnpm add --global "$package" & jobs+=($!)
check yarn npm/bin yarn global add "file:$package" & jobs+=($!)
check bun .bun/bin bun add --global "$package" & jobs+=($!)

failed=0
for job in "${jobs[@]}"; do wait "$job" || failed=1; done
exit $failed
