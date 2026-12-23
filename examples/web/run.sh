#!/bin/sh
# Needs `wasm-ld`, which `brew install lld` or `apt install lld` brings. The browser side of Blood
# UI is not part of the toolchain. It comes from BLOOD_SRC, a checkout of Blood, or else from one
# commit of the public repository, the one that `package.lock` names.
set -eu
cd "$(dirname "$0")/../.."
port="${1:-8080}"
site=.blood/garden
commit=$(sed -n 's/^ *commit: "\(.*\)"$/\1/p' package.lock | head -1)
if [ "$(cat "$site/commit" 2>/dev/null)" != "$commit" ]; then rm -rf "$site"; fi
mkdir -p "$site"
echo "$commit" > "$site/commit"

get() {
  if [ -n "${BLOOD_SRC:-}" ]; then
    cp "$BLOOD_SRC/$1" "$site/$2"
  elif [ ! -s "$site/$2" ]; then
    curl -fsS -o "$site/$2" "https://raw.githubusercontent.com/anomalyco/blood/$commit/$1"
  fi
}

for name in abi trap host window render editor; do get "pkg/ui/web/js/$name.js" "$name.js"; done
get pkg/ui/linux/shaders.wgsl.inc ui.wgsl
cp pulse/ui/chat.js examples/web/index.html "$site/"
blood build web.page --emit cdylib --target wasm32-unknown-unknown -o "$site/surface.wasm"
blood build web.main -o "$site/web"
exec "$site/web" "$port" "$site"
