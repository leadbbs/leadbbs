import {challenge, derive, digest, equal, headers, initAuth, random, rateLimit, validPassword} from './access.js';
import schema from './.site/schema.txt';

const wizard = '/install/default.asp';
const config = '/www/inc/BBSSetup.asp';
const decode = data => new TextDecoder().decode(data);
const failure = (status, text = '') => new Response(text,{status,headers});
const redirect = (to, extra={}) => new Response(null,{status:303,headers:{...headers,Location:to,...extra}});
const adminName = /^[a-z_][a-z0-9_-]{0,19}$/i;

export function initSite(sql) {
  initAuth(sql);
  sql.exec('CREATE TABLE IF NOT EXISTS lead_version (id INTEGER PRIMARY KEY)');
  sql.exec('CREATE TABLE IF NOT EXISTS admin_grant (id INTEGER PRIMARY KEY,session TEXT,expires INTEGER)');
  sql.exec('CREATE TABLE IF NOT EXISTS install_ticket (id INTEGER PRIMARY KEY,ticket TEXT,expires INTEGER,step INTEGER)');
  sql.exec('CREATE TABLE IF NOT EXISTS web_sessions (token TEXT PRIMARY KEY,asp TEXT,member INTEGER,expires INTEGER, cookies TEXT)');
  sql.exec('CREATE INDEX IF NOT EXISTS web_expiry ON web_sessions(expires)');
}

// Upgrade only the already activated v3 site. Never create an account or
// import a sample discussion. A mismatched database must fail closed.
export function installed(ctx, vfs, upgrade) {
  const {storage} = ctx;
  const sql = storage.sql;
  const version = sql.exec('SELECT id FROM lead_version').toArray();
  if (version.length === 0) {
    if (upgrade || sql.exec("SELECT 1 FROM sqlite_schema WHERE name GLOB 'leadbbs_*'").toArray().length) {
      throw new Error('Expected an existing forum');
    }
    return null;
  }
  const user = sql.exec(`SELECT u.UserName AS name FROM leadbbs_user u JOIN owner_auth a ON a.id=u.ID
    WHERE u.ID=1 AND a.setup IS NULL AND a.verifier IS NOT NULL`).one();
  if (!adminName.test(user.name) || version.length !== 1) throw new Error('Invalid supervisor');
  if (version[0].id === 3 && upgrade) {
    const original = decode(vfs.read(config));
    if (!original.includes('Response.Redirect "install/default.asp"')) throw new Error('Unexpected demo config');
    const data = original.replace('Response.Redirect "install/default.asp"', '')
      .replace('const DEF_UsedDataBase = 1','const DEF_UsedDataBase = 2')
      .replace('"data/global.asa"', '"sqlite:worker"').replace('",Admin,"','",'+user.name+',"');
    storage.transactionSync(() => {
      vfs.installConfig(new TextEncoder().encode(data));
      sql.exec("INSERT INTO leadbbs_setup(RID,ValueStr,ClassNum,saveData) VALUES(1051,'inc/BBSSetup.asp',0,?)",data);
      sql.exec('UPDATE lead_version SET id=4 WHERE id=3 RETURNING id').one();
    });
  } else if (version[0].id !== 4) throw new Error('Unsupported database version');
  const current = decode(vfs.read(config));
  if (!current.includes('sqlite:worker') || current.includes('Response.Redirect "install/default.asp"')) {
    throw new Error('Missing installed configuration');
  }
  // The original demo seed included only style 1002. Restore the other
  // installer entries once, preserving edits and any subsequent deletions.
  if (upgrade && !storage.kv.get('demo-skins')) {
    storage.transactionSync(() => {
      for (const statement of JSON.parse(schema)) {
        if (/^INSERT INTO "leadbbs_skin" VALUES\(100[013],/.test(statement)) {
          sql.exec(statement.replace(/;$/, ' ON CONFLICT(StyleID) DO NOTHING'));
        }
      }
      storage.kv.put('demo-skins',true);
    });
  }
  return user.name;
}

function result(body, cookie) {
  const h = new Headers(headers);
  h.set('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  if (cookie) h.set('Set-Cookie',cookie);
  return new Response(body,{headers:h});
}

// A random Worker secret proves deployment control before the ASP wizard can
// make any changes. Only a short-lived hashed browser ticket enters SQLite.
export async function install(request, ctx, vfs, code, asp) {
  const url = new URL(request.url);
  const path = url.pathname.toLowerCase();
  const post = request.method === 'POST';
  if (!post && ['/','/install/','/default.asp','/boards.asp'].includes(path)) return redirect(wizard);
  if (path !== wizard || !/^(?:\?step=[1-4])?$/i.test(url.search)) return failure(404);
  if (!code || code.length < 32) return failure(503,'Set the INSTALL_CODE Worker secret to start installation.');
  const step = Number(url.search.slice(6)) || 1;
  const {storage} = ctx;
  const sql = storage.sql;
  const cookie = '__Host-Install=';
  const attributes = '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=';
  const form = post ? new URLSearchParams(await request.text()) : null;
  if (post && step === 1) {
    if (await rateLimit(request,sql,'install',10)) return failure(429);
    if (!equal(await digest(code),await digest(form.get('code') || ''))) {
      return challenge('install','安装密钥无效。',401);
    }
    const ticket = random();
    sql.exec('INSERT OR REPLACE INTO install_ticket VALUES (1,?,?,1)',
      await digest(code + ticket),Date.now()+1800000);
    return redirect(wizard,{'Set-Cookie':cookie+ticket+attributes+1800});
  }
  const value = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-Install=([a-f0-9]{64})(?:;|$)/)?.[1];
  const state = value && sql.exec('SELECT step FROM install_ticket WHERE ticket=? AND expires>?',
    await digest(code+value), Date.now()).toArray()[0];
  if (!state) return step === 1 ? challenge('install') : failure(403);
  if (step > state.step || (post && step < 3) || (!post && step > 3)) return failure(403);
  if (post && form.get('submitflag') !== (step === 3 ? 'true' : 'true2')) return failure(400);
  const run = async fields => {
    const res = await asp(new Request(new URL(wizard+url.search,url),{
      method:request.method,body:fields ? new URLSearchParams(fields) : null
    }));
    if (!res.ok) throw new Error('Installer ASP failed');
    return res.text();
  };
  if (step < 4) {
    const page = await run(post ? {submitflag:'true'} : null);
    const next = step === 1 || step === 2 && page.includes('default.asp?step=3') ||
      step === 3 && post && page.includes('name=adminuser');
    if (next) sql.exec('UPDATE install_ticket SET step=max(step,?)',step+1);
    return result(page);
  }
  const name = form.get('adminuser') || '';
  const password = form.get('adminpassword') || '';
  if (!adminName.test(name) || !validPassword(password) || password !== form.get('adminpassword2')) {
    return failure(400,'管理员账号或密码无效，请返回重新填写。');
  }
  const salt = random();
  const verifier = await derive(password,salt);
  const legacy = random();
  let page;
  try {
    // The original ASP writes both the user and the config. Its VFS and ADO
    // use this same SQLite transaction. No network calls inside the transaction.
    await storage.transaction(async () => {
      for (const statement of JSON.parse(schema)) sql.exec(statement);
      page = await run({submitflag:'true2',adminuser:name,adminpassword:legacy,adminpassword2:legacy});
      sql.exec('SELECT ID FROM leadbbs_user WHERE ID=1 AND UserName=? COLLATE BINARY AND length(Pass)=32',name).one();
      const data = decode(vfs.read(config));
      if (!page.includes('<b>完成安装.</b>') || !data.includes('",'+name+',"') ||
          !data.includes('"sqlite:worker"') || data.includes('Response.Redirect "install/default.asp"')) {
        throw new Error('Incomplete forum setup');
      }
      sql.exec('SELECT ID FROM leadbbs_setup WHERE RID=1051 AND ClassNum=0 AND saveData=? COLLATE BINARY',data).one();
      sql.exec('INSERT INTO owner_auth(id,salt,verifier) VALUES (1,?,?)',salt,verifier);
      sql.exec('INSERT INTO lead_version VALUES(4)');
      sql.exec('DELETE FROM install_ticket');
    });
  } catch (error) {
    // Discard in-memory file metadata that may now differ from rolled-back SQLite.
    console.error('Installation failed',String(error));
    ctx.abort('Installer transaction rolled back');
  }
  return result(page,cookie+attributes+0);
}
