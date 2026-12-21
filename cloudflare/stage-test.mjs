// Test the exact output of Wrangler's dry run, including its Wasm and data loaders.
import {Miniflare, convertV4MiniflareOptions} from 'miniflare';
import {readdirSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {smoke} from './stage-smoke.mjs';

const dir = '.stage/dist/';
const modules = [{type: 'ESModule', path: dir + 'stage.js'}];
for (const [file,type] of [['forum.wasm','CompiledWasm'], ['private.bin','Data'], ['seed.txt','Text']]) {
  const names = readdirSync(dir).filter(name => name.endsWith('-' + file));
  if (names.length !== 1) throw new Error('Expected a single bundled ' + file);
  modules.push({type, path: dir + names[0]});
}
const token = randomBytes(32).toString('hex');
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1',
  compatibilityDate: '2026-04-01',
  modules,
  bindings: { STAGING_TOKEN: token },
  durableObjects: {FORUM: {className: 'Forum', useSQLite: true}},
  assets: {directory: '.stage/assets', binding: 'ASSETS', run_worker_first: true, routerConfig: {has_user_worker: true}}
}));
try {
  await mf.ready;
  await smoke((path, init) => mf.dispatchFetch('https://stage.example' + path, init), token);
} finally {
  await mf.dispose();
}
