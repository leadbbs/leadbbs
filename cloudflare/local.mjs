// Local test environment only. No Cloudflare API or production resources.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

export function createLocalForum({ persist, port = 0, bundle }) {
  return new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port,
    compatibilityDate: '2026-04-01',
    modules: [
      { type: 'ESModule', path: 'worker.js' },
      { type: 'ESModule', path: 'forum.js' },
      { type: 'ESModule', path: 'files.js' },
      { type: 'ESModule', path: 'fs/index.js' },
      { type: 'ESModule', path: 'sql.js' },
      { type: 'ESModule', path: '.build/wasm_exec.js' },
      { type: 'CompiledWasm', path: '.build/forum.wasm' },
      { type: 'Data', path: '.build/private.bin', contents: bundle },
      { type: 'Text', path: '.build/seed.json' }
    ],
    bindings: { LOCAL_FIXTURE: true, TRACE: process.env.LEADBBS_TRACE === "1" },
    durableObjects: { FORUM: {className: 'Forum', useSQLite: true} },
    resourcePersistencePath: persist,
    assets: {directory: '.build/assets', binding: 'ASSETS', run_worker_first: true, routerConfig: {has_user_worker: true}}
  }));
}
