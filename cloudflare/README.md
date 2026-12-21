# LeadBBS on local Cloudflare Workers

This is a container-free development port. Miniflare runs the Go build of AxonASP
inside Cloudflare's `workerd`. A SQLite-backed Durable Object holds the forum
database, sessions, generated files and uploads. The local commands below
require no Cloudflare account. The [private staging workflow](#private-staging)
uses GitHub Actions secrets for a separate, restricted deployment.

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
  recovery, generated includes and SQLite upload persistence and deletion.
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

The build skips the interactive installer. It generates `inc/BBSSetup.asp`
from the CI configuration and seeds SQLite on the first request to a new
object. Rebuilding preserves existing objects and their data.

| Component | Responsibility |
| --- | --- |
| `worker.js`, `local.mjs` | Route public assets and serialize dynamic requests through one named Durable Object per site. Keep ASP sources separate from public files. |
| `host/` | Adapt AxonASP's HTTP host to Wasm. Use a separate VM per request, release application locks on exit, and invalidate compiled includes after writes. |
| `ado/`, `sql.js` | Connect ADODB via Go's `database/sql` to synchronous Durable Object SQLite. Preserve ordinal fields and connection-specific insert IDs. |
| `sqlite.py`, `bundle.py` | Convert the MariaDB CI seed and package the site with a `sqlite:worker` connection. The ASP layer detects the SQLite prefix and shares the existing LIMIT queries. |
| `fs/` | Provide a case-insensitive filesystem over bundled files. Persist session files, generated files and uploads in SQLite chunks. An optional R2 mirror is disabled by default. |

Synchronous SQLite lets the existing ADO calls run inside the interpreter.
This design uses Durable Object SQLite, without a D1 binding. The fixture has
40 application tables and 130 explicit indexes. The converter supports the
checked-in test dump format only. A production data migration needs a separate
import and reconciliation pass. SQLite `NOCASE` only folds ASCII, so compare
non-ASCII names and searches before migrating real data. The Worker ADO adapter
does not support explicit multi-statement transactions. The admin storage
panel reports row counts where `dbstat` is unavailable.

## Private staging

The staging build uses a separate entry point, `stage.js`, and an isolated
`.stage/` directory. Run `npm run stage:check` after the local build to test
the actual Wrangler output inside workerd. This dry run requires no secrets.
The package contains only the ASP pages and includes needed to read a guest
forum, six static assets, the SQLite schema and a new anonymous sample
discussion. It omits login accounts, admin pages and test helpers.

The [Actions workflow](../.github/workflows/cloudflare.yml) builds from source
on a GitHub-hosted runner and uses `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` only in the deployment step. Scope the token to
Workers Scripts Edit on the staging account. No R2 bucket, D1 database,
custom domain or DNS change is required. The workflow targets
`leadbbs-staging-1311941781` on workers.dev. It creates a random bearer
credential for each run and uploads it as a Worker secret in the same
deployment. Only the CI runner knows that credential. Rerunning rotates it.
A request without the credential returns HTTP 404, including for assets.

On the isolated `ci/leadbbs-worker-m7` branch, an explicit push with a head
commit subject starting with `[stage] ` triggers the job. Other branches and
pull requests cannot trigger that push job. Once the workflow is on the
default branch, use **Actions → Cloudflare Workers → Run workflow** on
`main` with the default `staging` target. The smoke test checks anonymous denial, blocked
admin and helper paths, an authenticated asset and the guest board list,
board and topic. The live test cannot register users or post. It leaves the
protected Worker and SQLite object in place for subsequent runs.

## Single-owner forum on leadbbs.net

The `leadbbs-demo` Worker serves the public site with a separate SQLite
Durable Object. Visitors can read boards and topics. Registration is closed.
Only `wool` can publish, reply, edit and open the native management panel
for boards and categories. Uploads, SQL tools, account creation, installers
and test helpers remain unavailable on the public site. HTTP requests for
pages redirect to HTTPS. Authentication is available on the custom domain
and on the disposable local test site.

### First sign-in

1. Open [the activation page](https://leadbbs.net/owner/setup) on leadbbs.net.
   Enter the private one-time code and choose a password of 14–128 characters.
   Keep the code out of chat, issues, URLs and Git. Discard it after activation.
2. Use [the login page](https://leadbbs.net/owner/login) for subsequent visits.
   The top navigation includes **发新帖** to start a topic, **回复** to reply,
   **编辑** to edit and **管理中心** for the administration panel.
3. Click **wool** to change the password or **退出** to sign out. Each new
   login or password change invalidates the previous session. Sessions have an
   eight-hour lifetime. The cookie is Secure, HttpOnly and SameSite=Strict.

The v2 seed preserves [非官方网站](https://leadbbs.net/mini/Default.asp?Action=a&b=100&id=2260955),
originally posted by wool on 2026-07-30 at 23:51:53. The v3 migration verifies
the existing post and empty user table, creates user 1, and links the post
in one transaction. The public ASP configuration makes wool the supervisor.
The Worker verifies the password in SQLite with salted PBKDF2 and uses
independent random legacy credentials inside the object. ASP never sees
the owner's chosen password or browser session. Guests and the owner have
separate server-side ASP sessions. No provisioning occurs on the private
staging site.

For a new empty deployment, provision `OWNER_SETUP_HASH` with the hex SHA-256
digest of a fresh 32-byte random value encoded as unpadded base64url.
The input to SHA-256 is the text the owner types, without a trailing newline.
Only a digest belongs in the deployment configuration. The object stores it
on first initialization. Provisioning again cannot overwrite a password or
re-enable a consumed code. There is no public account recovery endpoint.

### Testing and deployment

Run `npm run demo:check` after `npm run build`. Use Playwright Chromium or set
`LEADBBS_CHROMIUM` to a local executable. A fresh local SQLite object tests
activation, password changes, session revocation, admin access and real
publishing. The write tests run only on loopback with a random local code.

Publish with the explicit `demo` target or the `[demo] ` prefix on the
isolated CI branch. The public checks run without owner credentials and
leave the activation form untouched. The custom domain and workers.dev
address are independent routes to the same public Worker. Disabling only
workers.dev leaves the custom domain active.

## Guest performance and timing

Both guest packages compile the forum index, board and topic during the
build. `precompile.mjs` runs the same Wasm binary that will serve requests.
The object imports each program from the private bundle on first use and
sets `X-ASP-Program: precompiled` on that response. Subsequent requests reuse
AxonASP's in-memory script cache. The guest index calls the original sidebar
query directly so a generated include cannot invalidate the compiled pages.
Every page request still executes ASP and queries SQLite. The full local
fixture retains the editable includes and compiles scripts on demand.

The public footer preserves LeadBBS's ASP timer and SQL query count.
Cloudflare's clock can stay fixed during CPU work, so `0.0000` is possible.
The extra **Worker round trip** and `Server-Timing: forum;dur=…` measure
elapsed milliseconds from dispatch to receipt of the Durable Object's
response. This includes internal network time and queueing. It excludes
the visitor's connection, HTML rewriting and browser rendering.

Run `node measure.mjs https://<demo-host>/` from `cloudflare/` to measure
the full HTML fetch for each route. The script reports the first request
separately and the median of three repeats. The first request may hit a
warm object. CI waits for the deployed version tag on a static asset
before measuring. Compare runs from the same location when possible, since
the Durable Object lives in one region and runner locations can change.

These [baseline](https://github.com/leadbbs/leadbbs/actions/runs/50710692757)
and [precompiled](https://github.com/leadbbs/leadbbs/actions/runs/50711683746)
samples used separate GitHub runners. All values are milliseconds for the
HTML response. The index was requested first. The board and topic
then used the same running object.

| Page | First before | First after | Repeat median before | Repeat median after |
| --- | ---: | ---: | ---: | ---: |
| Forum index | 1857 | 1171 | 115 | 146 |
| Board | 3529 | 134 | 128 | 104 |
| Topic | 2658 | 146 | 122 | 140 |

The largest gain was on first visits to the board and topic. Repeat
times varied in both directions. The first index request still spent
838 ms waiting for the object, including Wasm startup.

## What remains before production

- Verify Cloudflare accepts the full bundle and measure cold starts, CPU,
  total isolate memory, upload sizes, backup sizes and concurrency. The local
  `X-Wasm-Bytes` header measures linear memory only. Go's memory target is soft,
  and JS buffers also consume memory. One hot forum serializes all dynamic
  requests. ASP Application values reset on eviction, while saved sessions
  and database changes survive.
- Verify remote storage, backup and restore before considering a cutover.
  Uploads share the database's storage quota. Activating R2 on the account
  alone does not enable mirroring. That would also require an `UPLOADS`
  bucket binding and a plan to copy existing files. Run
  `node fs/test.mjs --r2` to exercise the optional mirror locally.
  QQ login, Alipay and outbound email remain outside local parity. Both SQLite
  hosts skip the legacy MSXML admin update check.

## Upstream source

The build uses [AxonASP Server v2.3.5 by G3pix Ltda](https://github.com/guimaraeslucas/axonasp/tree/v2.3.5)
under MPL-2.0. The adapter scripts apply the changes to a fresh copy on each
build. Preserve upstream notices and provide the corresponding covered source
under the MPL when distributing a modified build. Generated binaries, local
database files and downloaded dependencies stay out of Git and native releases.
