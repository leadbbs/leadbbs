# LeadBBS on local Cloudflare Workers

This is a container-free development port. Miniflare runs the Go build of AxonASP
inside Cloudflare's `workerd`. A SQLite-backed Durable Object holds the forum
database, and a local R2 bucket stores a second copy of uploads. These commands
use no Cloudflare account or credentials and make no deployment.

**Keep this fixture on loopback.** It includes the repository's known test
accounts and privileged ASP helpers. The browser suites create posts, delete
users and change site settings. Use disposable data only. Never publish the
local bundle or expose it through a tunnel.

## Build and test

Use a Linux Git checkout with Bash, curl, tar, sha256sum, Python 3.10 or newer
with SQLite, Go 1.26.4 and Node.js 24 with npm. The first build downloads
dependencies and checks the AxonASP source archive against its pinned SHA-256.

```sh
cd cloudflare
npm ci --cache .build/npm-cache
npm run probe
npm run build
npm run check
# Skip this download when chromium is already on PATH.
npx playwright install chromium
npm test -- --parallel
```

- The optional probe runs a small ASP expression twice with the unmodified
  upstream Wasm engine. The forum build applies the adapters in a temporary
  copy and generates the private scripts, fixture database and public assets.
- The focused checks exercise the ASP host, database operations, session
  recovery, generated includes, upload handling and R2 persistence.
- The parallel command starts four fresh sites on 127.0.0.1 ports 8801–8804,
  runs the 25 existing Playwright suites, and stops those sites. It prints the
  temporary directories for logs and state. A failed assertion or missing
  suite summary makes the command fail, as do ASP, ADO and filesystem errors
  in the Worker logs. Set `LEADBBS_CHROMIUM` to use a specific
  Chromium executable. Set `LEADBBS_TRACE=1` to log request paths, statuses and
  Wasm linear memory in bytes.

For interactive development, run `npm run dev` after building. It listens at
`http://127.0.0.1:8787/` and keeps state in `.build/state`. Use `PORT` to change
the port or `LEADBBS_STATE=$(mktemp -d) npm run dev` to start fresh. In another
terminal under `cloudflare/`, use `npm test -- 01 02 03` to run selected suites
against that site. Suite 03 searches for a post made by 01, and 04 needs a
threaded reply created by 01. Suite 08 needs previous moderation activity.
Prefer the parallel command for a clean full run.

Stop the dev server and rebuild after edits to ASP, assets, the seed or the
adapters. The build reads working copies of Git-tracked site files. New site
files must be added to Git before bundling. The initial seed only runs once
per data directory, and saved file changes take precedence over bundled files.

## Local validation

The M6 run passed **489 of 489 checks across all 25 suites** on local
`workerd` with Chromium 156. The run included three new assertions that
verify the admin and moderator expiry sweeps reach their success messages.
The existing crawl still allows known missing assets from the upstream site.
The server logs contained no ASP, ADO or virtual filesystem errors.

The Wasm module was 37,611,077 bytes before compression. The private script
and file bundle adds about 10.6 MB. In this run, the highest observed Wasm
linear memory was 89 MiB while exporting a backup. These figures depend on
the fixture, request order and runtime. They do not establish whether the
full Worker fits a deployed isolate.

## Compare with native AxonASP

For a separate SQLite comparison, set `AXONASP_HOME` to a native AxonASP Server
2.3.5 installation containing `axonasp-http` and `config/`. Use an isolated
machine because the native listener can bind beyond loopback.

```sh
# From cloudflare/ in the managed workspace
AXONASP_HOME=/workspace/.lead-dev/engine/opt/axonasp bash native.sh
# In a second terminal in cloudflare/
npm test -- http://127.0.0.1:9696 01
```

This copies the site, engine and config to a temporary directory and builds a
fresh SQLite database. It leaves the existing MariaDB installation alone.
To target a separately provisioned, disposable MariaDB test site, use
`LEADBBS_TEST_SQLITE=0 npm test -- http://127.0.0.1:9596 01` with its local port.
The original MariaDB CI runner remains in `test/browser/run-all.sh`.

## How the port works

| Component | Responsibility |
| --- | --- |
| `worker.js`, `local.mjs` | Route public assets and serialize dynamic requests through one named Durable Object per site. Keep ASP sources separate from public files. |
| `host/` | Adapt AxonASP's HTTP host to Wasm. Use a separate VM per request, release application locks on exit, and invalidate compiled includes after writes. |
| `ado/`, `sql.js` | Connect ADODB via Go's `database/sql` to synchronous Durable Object SQLite. Preserve ordinal fields and connection-specific insert IDs. |
| `sqlite.py`, `bundle.py` | Convert the MariaDB CI seed and package the site with a `sqlite:worker` connection. The ASP layer detects the SQLite prefix and shares the existing LIMIT queries. |
| `fs/` | Provide a case-insensitive filesystem over bundled files. Persist session files, generated files and uploads in SQLite chunks. Mirror uploads into R2 and retry pending changes on a later flush. |

Synchronous SQLite lets the existing ADO calls run inside the interpreter.
This design uses Durable Object SQLite, without a D1 binding. The fixture has
40 application tables and 130 explicit indexes. The converter supports the
checked-in test dump format only. A production data migration needs a separate
import and reconciliation pass. SQLite `NOCASE` only folds ASCII, so compare
non-ASCII names and searches before migrating real data. The Worker ADO adapter
does not support explicit multi-statement transactions. The admin storage
panel reports row counts where `dbstat` is unavailable.

## What still needs private staging

- Build a separate staging entry point with access controls, fresh credentials
  and real client-address handling. Exclude test helpers and fixture accounts.
  The local entry point requires a fixture flag and a loopback hostname.
- Verify Cloudflare accepts the full bundle and measure cold starts, CPU,
  total isolate memory, upload sizes, backup sizes and concurrency. The local
  `X-Wasm-Bytes` header measures linear memory only. Go's memory target is soft,
  and JS buffers also consume memory. One hot forum serializes all dynamic
  requests. ASP Application values reset on eviction, while saved sessions
  and database changes survive.
- Verify remote storage, backup and restore before considering a cutover.
  QQ login, Alipay and outbound email remain outside local parity. Both SQLite
  hosts skip the legacy MSXML admin update check.

## Upstream source

The build uses [AxonASP Server v2.3.5 by G3pix Ltda](https://github.com/guimaraeslucas/axonasp/tree/v2.3.5)
under MPL-2.0. The adapter scripts apply the changes to a fresh copy on each
build. Preserve upstream notices and provide the corresponding covered source
under the MPL when distributing a modified build. Generated binaries, local
database files and downloaded dependencies stay out of Git and native releases.
