#!/usr/bin/env bash
# Optional native SQLite comparison site, using the same fixture as workerd.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
home=${AXONASP_HOME:-/opt/axonasp}
if [[ ! -x $home/axonasp-http ]]; then
  echo 'Set AXONASP_HOME to the directory containing AxonASP Server 2.3.5.' >&2
  exit 1
fi
port=${PORT:-9696}
[[ $port =~ ^[0-9]+$ ]] || exit 2
run=$(mktemp -d "${TMPDIR:-/tmp}/leadbbs-native.XXXXXXXX")
echo "Disposable native SQLite site: $run"
mkdir -p "$run/site" "$run/engine"
# AxonASP uses its working directory for configuration and session files.
cp -R "$home/config" "$home/axonasp-http" "$run/engine/"
git ls-files -z -- . ':!cloudflare' ':!install' ':!docs' ':!.github' |
  tar --null -T - -cf - | tar -C "$run/site" -xf -
python3 cloudflare/sqlite.py test/fixtures/seed.sql "$run/leadbbs.sqlite"
python3 cloudflare/sqlite.py --config test/fixtures/BBSSetup.ci.asp "sqlite:$run/leadbbs.sqlite" >"$run/site/inc/BBSSetup.asp"
cd "$run/site"
mkdir -p temp images/upload/face images/temp data/backup
sed -e "s#^web_root = .*#web_root = \"$PWD/\"#" -e "s/^server_port = .*/server_port = $port/" axonasp.example.toml >axonasp.toml
export AXONASP_HOME="$run/engine"
exec bash start-server.sh
