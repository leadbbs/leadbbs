#!/usr/bin/env bash
# Compile an isolated copy of AxonASP Server. Never modify the native installation.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build
# In the managed cloud workspace the home directory may be read-only.
if [[ ! -w "$HOME" ]]; then
  export GOPATH=${GOPATH:-$PWD/.build/gopath}
  export GOCACHE=${GOCACHE:-$PWD/.build/cache}
fi
if ! go env GOROOT >/dev/null 2>&1 && [[ -x /workspace/go/bin/go ]]; then
  export PATH=/workspace/go/bin:$PATH
fi
if ! go env GOROOT >/dev/null 2>&1; then
  echo 'Install Go 1.26.4 and place its bin directory on PATH.' >&2
  exit 1
fi
archive=.build/axonasp-2.3.5.tar.gz
if [[ ! -f "$archive" ]]; then
  curl --retry 3 -fsSL https://codeload.github.com/guimaraeslucas/axonasp/tar.gz/refs/tags/v2.3.5 -o "$archive.part"
  mv "$archive.part" "$archive"
fi
echo "b0ea22412f4f218a6ac04d14b3e25d3ddfdac20c784de976ea3490fbde76f8d9  $archive" | sha256sum -c -
src=$(mktemp -d "$PWD/.build/src.XXXXXXXX")
trap 'rm -rf "$src"' EXIT
tar -xzf "$archive" -C "$src" --strip-components=1
# Go may select a different toolchain after reading the engine's go.mod.
cp "$(cd "$src" && go env GOROOT)/lib/wasm/wasm_exec.js" .build/wasm_exec.js
target=forum
if [[ ${1-} == --probe ]]; then
  target=stock
else
  for adapter in ado fs host; do
    python3 "$adapter/patch.py" "$src"
  done
  python3 host/optimize.py "$src"
  if [[ ${1-} == --site ]]; then python3 site.py; else python3 bundle.py; fi
fi
out="$PWD/.build/$target.wasm"
(cd "$src" && GOOS=js GOARCH=wasm go build -buildvcs=false -mod=readonly -trimpath -ldflags="-s -w" -o "$out" ./wasm)
if [[ $target == stock ]]; then node probe.mjs; fi
