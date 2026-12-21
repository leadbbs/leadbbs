// Validate the deployable bundle. No helper ASP files, real accounts or secrets.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {testInstall,checkInstalled} from './install-test.mjs';
import {testMember} from './member-test.mjs';

const dir = '.site/dist/';
const modules = [{type:'ESModule',path:dir+'site.js'}];
for (const [name,type] of [['forum.wasm','CompiledWasm'], ['private.bin','Data'], ['schema.txt','Text']]) {
  const files = readdirSync(dir).filter(f => f.endsWith('-'+name));
  assert.equal(files.length,1);
  modules.push({type,path:dir+files[0]});
}
function start(persist, bindings={}) {
  return new Miniflare(convertV4MiniflareOptions({
    host:'127.0.0.1',port:0,compatibilityDate:'2026-04-01',modules,
    bindings:{VERSION:{tag:'local'},...bindings},resourcePersistencePath:persist,
    durableObjects:{FORUM:{className:'Forum',useSQLite:true}},
    assets:{directory:'.site/assets',binding:'ASSETS',run_worker_first:true,routerConfig:{has_user_worker:true}}
  }));
}
const persist = mkdtempSync(join(tmpdir(),'leadbbs-site-'));
const code = randomBytes(32).toString('hex');
const browser = await chromium.launch({executablePath:process.env.LEADBBS_CHROMIUM || undefined});
let mf;
try {
  mf = start(persist);
  const page = await mf.dispatchFetch('https://example.org/install/default.asp');
  assert.equal(page.status,503,'A site with no install code must fail closed');
  await mf.dispose();
  mf = start(persist,{INSTALL_CODE:code});
  const base = await mf.ready;
  const account = await testInstall(browser,base,code);
  console.log('Five-step ASP installation, original login, supervisor checks and installer lock passed.');
  await mf.dispose();
  mf = start(persist);
  const next = await mf.ready;
  await checkInstalled(browser,next,account);
  console.log('Reopened installed site with no INSTALL_CODE after restart.');
  await testMember(browser,next,persist);
  await mf.dispose();

  // Simulate the previous deployment format on this disposable database:
  // credentials and posts, but no writable copy of BBSSetup.asp. Never
  // open a supplied path or the production database.
  const path = readdirSync(join(persist,'do'),{recursive:true}).find(f=>/\/[a-f0-9]{64}\.sqlite$/.test(f));
  const db = new DatabaseSync(join(persist,'do',path));
  const before = db.prepare('SELECT count(*) n FROM leadbbs_announce').get().n;
  assert.ok(before>=2);
  db.exec(`UPDATE lead_version SET id=3;
    DELETE FROM leadbbs_skin WHERE StyleID != 1002;
    UPDATE leadbbs_skin SET ScreenWidth='Existing style' WHERE StyleID=1002;
    DELETE FROM lead_fs WHERE path='/www/inc/bbssetup.asp';
    DELETE FROM lead_fs_parts WHERE path='/www/inc/bbssetup.asp';
    DELETE FROM leadbbs_setup WHERE RID=1051;`);
  db.close();
  mf = start(persist,{UPGRADE_V3:'yes'});
  const migrated = await mf.ready;
  await checkInstalled(browser,migrated,account);
  await mf.dispose();
  const reopened = new DatabaseSync(join(persist,'do',path));
  assert.equal(reopened.prepare('SELECT count(*) n FROM leadbbs_announce').get().n,before);
  assert.equal(reopened.prepare('SELECT id FROM lead_version').get().id,4);
  assert.equal(reopened.prepare('SELECT count(*) n FROM leadbbs_user').get().n,2);
  assert.deepEqual(reopened.prepare('SELECT StyleID FROM leadbbs_skin ORDER BY StyleID').all().map(r => r.StyleID),
    [1000,1001,1002,1003]);
  assert.equal(reopened.prepare('SELECT ScreenWidth FROM leadbbs_skin WHERE StyleID=1002').get().ScreenWidth,'Existing style');
  reopened.exec('DELETE FROM leadbbs_skin WHERE StyleID=1003');
  reopened.close();
  console.log('Upgrading an activated v3 forum preserved both accounts, the supervisor password and all posts.');
  mf = start(persist,{UPGRADE_V3:'yes'});
  const picker = await mf.dispatchFetch('https://example.org/User/BoardStyle.asp?b=0&action=extended');
  assert.equal(picker.status,200);
  const html = await picker.text();
  assert.ok(html.includes('01001.css') && !html.includes('01003.css'));
  console.log('Demo upgrade added missing themes once and preserved later administrator changes.');
} finally {
  await browser.close();
  await mf?.dispose();
  rmSync(persist,{recursive:true,force:true});
}
