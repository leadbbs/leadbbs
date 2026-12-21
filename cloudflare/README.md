# Deploy LeadBBS on Cloudflare Workers

Choose this path for AxonASP compiled to WebAssembly with one SQLite-backed
Durable Object per forum. The [Linux quick start](../README.md#quick-start-release-zip)
uses native AxonASP and MariaDB. Both run the LeadBBS installer. The Worker
starts with no users or discussions. No container, D1 database or R2 bucket
is required.

## Install a new forum

Use a Linux Git checkout, Bash, curl, tar, sha256sum, Python 3.10+ with SQLite,
Go 1.26.4 and Node.js 24 with npm. The package is about 9.2 MiB compressed.
Choose a Workers plan that supports a Worker of that size and SQLite Durable
Objects. The free plan's 3 MiB script limit is too small.

1. In a clean checkout, edit `cloudflare/wrangler.json` and set `name` to
   a **new, unique Worker name** in your account. Keep the `FORUM` binding,
   `Forum` class and migration tag. The repository's `wrangler.demo.json`
   and `wrangler.stage.json` belong to existing sites. Use the default
   `wrangler.json` for your deployment.
2. Build, exercise the installer in a disposable local browser and deploy
   using Wrangler. If you already have Chromium, set `LEADBBS_CHROMIUM`
   to its absolute path instead of downloading a browser.

   ```sh
   cd cloudflare
   npm ci
   npx playwright install chromium
   npx wrangler login
   npm run site:deploy
   ```

3. Generate a random secret of at least 32 characters in a password manager.
   Run `npx wrangler secret put INSTALL_CODE` and paste the secret at its
   prompt. The forum refuses setup without this secret. Keep it out of
   Git, URLs, screenshots and chat.
4. Open the HTTPS address printed by Wrangler. At `/install/default.asp`,
   enter the secret. Follow the original five-step ASP wizard. Confirm the
   environment checks and the bound SQLite connection, then choose the
   administrator name and password. Names begin with an ASCII letter or
   underscore and allow letters, numbers, hyphens and underscores up to
   20 characters. Choose a unique password of 14–128 characters.
5. Visit `/User/Login.asp`, sign in and open `/manage/default.asp`.
   Re-enter the administrator password to unlock management for 15 minutes.
   The installer closes permanently in SQLite. Remove the unused secret with
   `npx wrangler secret delete INSTALL_CODE`. A restart or redeployment
   cannot reopen the wizard.

For repeat deployments run `npm run site:deploy` from the same checkout with
the same Worker name, account, binding and class. The build takes the forum
sources from `git archive HEAD`, excluding runtime files and test helpers.
Commit changes to the ASP release files before rebuilding. Worker adaptations
are applied only to the packaged copies. Keep the SQLite object when changing
domains. Optionally set `vars.FORUM_HOST` to the canonical hostname once its
custom domain is connected. No DNS changes are made by these commands.

## What runs on the Worker

The installer converts the checked-in `install/database/mysql.sql` into the
40 SQLite tables, indexes and stock board, category and style defaults. The
database step probes the live ADO connection. The final ASP request creates
the supervisor, writes `inc/BBSSetup.asp` and saves its configuration record.
The schema, configuration, supervisor credential and lock share one SQLite
transaction. The browser never supplies a database connection string.
No CI dump, site-specific user or imported topic is part of a fresh install.

The normal ASP pages provide the desktop forum, Mini, registration, CAPTCHA,
login, publishing, messages, moderation, CMS, plugins and administration.
The following differences matter for a public deployment.

- The administrator uses the original login form with a Worker-managed salted
  PBKDF2 verifier. Only the active administrator session can unlock management
  and backups. Change the administrator password at `/owner/password`.
  There is no external recovery service. Keep a recovery plan and a separate
  backup of the complete Durable Object before upgrades. A forum SQL export
  omits private credentials, virtual files and attachments.
- Regular members use the original LeadBBS account system, including its
  legacy MD5 password storage and 15-character limit. Use unique demo
  passwords. Browser sessions use opaque secure cookies. The Worker checks
  POST origins and rate-limits login and registration. Classic ASP still
  requires inline JavaScript. These checks do not constitute a security audit.
- The **风格** menu remembers the selected theme in a browser cookie on this
  host. The Worker passes only a numeric preference with an installed stylesheet
  to the original ASP. The footer’s **清空COOKIE** button resets the theme and
  signs out the current member or administrator. **退出** keeps the chosen theme.
- Authenticated uploads use SQLite. The Worker checks file types and limits
  each request to three files totaling 2 MiB, with ten files per account per
  day. PNG, JPEG and GIF display inline. UTF-8 text and PDF are downloads.
  Remote image fetching is disabled. Monitor database and request quotas.
- Administration includes user, board, settings, template, backup and
  maintenance pages. The SQL console accepts limited single-table SELECT
  queries. Static markup and CSS are editable. Changes to executable source,
  remote software updates and infrastructure settings go through deployment.
  QQ login, Alipay and outbound email are outside the supported integrations.

## Verify without a Cloudflare account

Run `npm run site:build` and `npm run site:check` after installing dependencies
and Chromium. The test deploys only to local workerd, uses a temporary SQLite
directory, verifies the wizard and restart, registers a member and checks
posting, protected attachments, theme selection and previews, title and author visibility, admin controls
and an upgrade from the earlier configuration format. Pull requests run
these checks without Cloudflare credentials. Tests never submit forms to the
public site.

## Separate developer fixture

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

## How the developer fixture works

Only the loopback and private staging fixtures skip the interactive installer. It generates `inc/BBSSetup.asp`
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

## Existing leadbbs.net deployment

The maintainer-only `demo` job uses the original Worker and Durable Object.
It requires an already activated database. Its migration writes the missing
configuration, keeps the administrator verifier and discussions and retires
the original activation endpoint. It refuses an empty database. Only GET
requests are used for live verification. The fresh installation procedure
above is independent of that job.

## Upstream source

The build uses [AxonASP Server v2.3.5 by G3pix Ltda](https://github.com/guimaraeslucas/axonasp/tree/v2.3.5)
under MPL-2.0. The adapter scripts apply the changes to a fresh copy on each
build. Preserve upstream notices and provide the corresponding covered source
under the MPL when distributing a modified build. Generated binaries, local
database files and downloaded dependencies stay out of Git and native releases.
