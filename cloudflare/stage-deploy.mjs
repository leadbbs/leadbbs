// Run only from the manually requested staging job. Never log account details,
// the generated bearer token, application bodies or the Worker URL.
import {randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {smoke} from './stage-smoke.mjs';

const config = JSON.parse(readFileSync('wrangler.stage.json', 'utf8'));
const name = config.name;
const account = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
const token = process.env.CLOUDFLARE_API_TOKEN?.trim();

async function workers(path, optional = false) {
  const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/' + path, {
    redirect: 'error', headers: {Authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(30000)
  });
  const data = await response.json();
  if (optional && response.status === 404 && data.errors?.some(e => e.code === 10007)) return null;
  if (!response.ok || !data.success) {
    const codes = (data.errors || []).map(e => Number(e.code)).join(',');
    throw new Error('Workers API returned HTTP ' + response.status + ' with codes ' + codes);
  }
  return data.result;
}

function deploy(password) {
  const dir = mkdtempSync(join(tmpdir(), 'leadbbs-staging-'));
  try {
    const secrets = join(dir, 'secrets.json');
    writeFileSync(secrets, JSON.stringify({STAGING_TOKEN: password}), {mode: 0o600});
    const result = spawnSync('node_modules/.bin/wrangler', [
      'deploy', '--config', 'wrangler.stage.json', '--secrets-file', secrets
    ], {encoding: 'utf8', timeout: 240000, env: {
      ...process.env, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token,
      WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', NO_COLOR: '1'
    }});
    const messages = (result.stdout || '') + (result.stderr || '');
    for (const metric of messages.match(/(?:Total Upload|Worker Startup Time): [0-9. /a-zA-Z:]+/g) || []) {
      console.log('::notice::' + metric);
    }
    if (result.status !== 0) {
      const codes = [...messages.matchAll(/code:\s*(\d+)/gi)].map(m => m[1]).join(',');
      // Only pass bounded, redacted diagnostic lines to the Actions summary.
      const safe = messages.replaceAll(token, '***').replaceAll(account, '***').replaceAll(password, '***')
        .replace(/https?:\/\/\S+/g, '[url]').replace(/\x1b\[[0-9;]*m/g, '');
      const lines = safe.split('\n').filter(s => /error|failed|exceed|limit|too large|denied|permission|not allowed|invalid|must be/i.test(s));
      throw new Error('Wrangler failed (codes ' + (codes || 'unknown') + '). ' +
        lines.slice(-5).map(s => s.trim()).join(' ').slice(0, 650));
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

async function main() {
  if (process.env.GITHUB_REPOSITORY_ID !== '1311941781' || name !== 'leadbbs-staging-1311941781' ||
      !token || !/^[a-f0-9]{32}$/i.test(account)) throw new Error('Check the repository, account ID and API token.');
  const {subdomain} = await workers('subdomain');
  if (!/^[a-z0-9-]+$/i.test(subdomain || '')) throw new Error('Configure workers.dev for this account.');
  // Refuse to replace an unrelated script with the same name.
  const settings = await workers('scripts/' + name + '/settings', true);
  if (settings) {
    if (!settings.bindings?.some(b => b.name === 'STAGING_PROJECT' && b.text === config.vars.STAGING_PROJECT)) {
      throw new Error('An existing script lacks the staging project marker. Refusing to replace it.');
    }
  }
  console.log('::notice::Workers and workers.dev access verified.');
  const password = randomBytes(32).toString('hex');
  console.log('::add-mask::' + password);
  deploy(password);
  console.log('::notice::Deployed the protected staging Worker with SQLite.');
  const base = 'https://' + name + '.' + subdomain + '.workers.dev';
  const request = (path, init) => fetch(base + path, {...init, redirect: 'manual', signal: AbortSignal.timeout(30000)});
  for (let attempt = 0; ; attempt++) {
    try {
      const results = await smoke(request, password);
      for (const {name, memory, elapsed} of results) {
        console.log('::notice::' + name + ' response ' + elapsed + ' ms from CI, Wasm memory ' + memory + ' bytes.');
      }
      console.log('::notice::Live guest pages, assets and private access checks passed.');
      break;
    } catch (error) {
      if (attempt >= 4 || /Anonymous .* HTTP 200/.test(error.message)) throw error;
      await sleep(5000);
    }
  }
}

main().catch(error => {
  console.log('::error::' + error.message.replace(/[\r\n%]/g, ' '));
  process.exitCode = 1;
});
