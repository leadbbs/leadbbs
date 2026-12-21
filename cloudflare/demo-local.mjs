import {Miniflare, convertV4MiniflareOptions} from 'miniflare';
import {readdirSync} from 'node:fs';
import {browse} from './demo-browser.mjs';
import {testOwner} from './owner-test.mjs';
import {randomBytes,createHash} from 'node:crypto';
const code = process.env.LOCAL_SETUP_CODE || randomBytes(32).toString('hex');
const OWNER_SETUP_HASH = createHash('sha256').update(code).digest('hex');
const dir = '.stage/public-dist/';
const modules = [{type:'ESModule',path:dir+'demo.js'}];
for (const [name,type] of [['forum.wasm','CompiledWasm'], ['private.bin','Data'], ['seed.txt','Text']]) {
  const files = readdirSync(dir).filter(f => f.endsWith('-'+name));
  if (files.length !== 1) throw new Error('Unexpected modules for '+name);
  modules.push({type,path:dir+files[0]});
}
const mf = new Miniflare(convertV4MiniflareOptions({
  host:'127.0.0.1', port: Number(process.env.PORT || 0),
  compatibilityDate:'2026-04-01', modules, bindings:{OWNER_SETUP_HASH,VERSION:{tag:'local'}},
  durableObjects:{FORUM:{className:'Forum',useSQLite:true}},
  assets:{directory:'.stage/demo-assets',binding:'ASSETS',run_worker_first:true,routerConfig:{has_user_worker:true}}
}));
try {
  const base = await mf.ready;
  if (process.argv.includes('--serve')) {
    console.log(base.href);
    await new Promise(resolve => process.on('SIGTERM',resolve));
  } else {
    await browse(base, {fresh:true});
    await testOwner(base, code);
  }
} finally {
  await mf.dispose();
}
