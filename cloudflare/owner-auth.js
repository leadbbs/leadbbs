// Authentication is confined to the SQLite object. The public site has one
// pre-provisioned principal. Neither setup nor login can create another one.
import {ownerPage} from './owner-pages.js';

const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const digest = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))));
const equal = (a,b) => a.length === b.length && crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b));
const lifetime = 8 * 3600;
const cookie = '__Host-LeadBBS';
const headers = {
  'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'private, no-store',
  'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
  'X-Robots-Tag':'noindex, nofollow',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};

export function initAuth(sql, setupHash) {
  sql.exec(`CREATE TABLE IF NOT EXISTS owner_auth (
    id INTEGER PRIMARY KEY CHECK(id=1), setup TEXT, salt TEXT, verifier TEXT,
    session TEXT, expires INTEGER, asp TEXT)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS owner_attempts (
    bucket TEXT PRIMARY KEY, started INTEGER NOT NULL, attempts INTEGER NOT NULL)`);
  // Redeploying with a different or absent binding cannot re-enable setup.
  if (/^[a-f0-9]{64}$/.test(setupHash)) {
    sql.exec('INSERT OR IGNORE INTO owner_auth(id,setup) VALUES(1,?)', setupHash);
  }
}

async function derive(password, salt) {
  const key = await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  // Workers caps Web Crypto PBKDF2 at 100,000 iterations per call.
  const bits = await crypto.subtle.deriveBits({
    name:'PBKDF2', hash:'SHA-256', iterations:100000, salt:encoder.encode(salt)
  },key,256);
  return hex(new Uint8Array(bits));
}

export async function ownerSession(request, sql) {
  const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-LeadBBS=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!token) return null;
  return sql.exec('SELECT session,asp FROM owner_auth WHERE session=? AND expires>?',
    await digest(token), Date.now()).toArray()[0] || null;
}

function redirect(target, value) {
  const h = new Headers(headers);
  h.set('Location', target);
  if (value !== undefined) h.set('Set-Cookie', cookie + '=' + value +
    '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + (value ? lifetime : 0));
  return new Response(null, {status:303,headers:h});
}

function allowed(sql, bucket, now, cap) {
  const {attempts} = sql.exec(`INSERT INTO owner_attempts VALUES(?,?,1)
    ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts`, bucket, now).one();
  return attempts <= cap;
}

export async function authPage(request, storage, session) {
  const sql = storage.sql;
  const url = new URL(request.url);
  const view = url.pathname.slice('/owner/'.length);
  if (url.search || !['login','setup','logout','password'].includes(view)) {
    return new Response(null, {status:404,headers});
  }
  const show = (error='',status=200) => new Response(ownerPage(view,error),{status,headers});
  const account = sql.exec('SELECT setup,salt,verifier FROM owner_auth WHERE id=1').toArray()[0];
  if (view === 'setup' && !account?.setup) return new Response(null,{status:404,headers});
  if ((view === 'logout' || view === 'password') && !session) return redirect('/owner/login');
  if (view === 'login' && session) return redirect('/');
  if (request.method === 'GET') return show();
  if (request.method !== 'POST' || request.headers.get('Origin') !== url.origin) {
    return new Response(null,{status:403,headers});
  }
  if (view === 'logout') {
    sql.exec('UPDATE owner_auth SET session=NULL, expires=NULL, asp=NULL WHERE session=?',session.session);
    return redirect('/','');
  }
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    return new Response(null,{status:415,headers});
  }
  const now = Date.now();
  const bucket = await digest(request.headers.get('X-Forum-Client-IP') || 'unknown');
  sql.exec('DELETE FROM owner_attempts WHERE started <= ?',now-300000);
  if (!allowed(sql,'all',now,100) || !allowed(sql,bucket,now,10)) {
    return show('尝试次数过多，请在五分钟后重试。',429);
  }
  const form = new URLSearchParams(await request.text());
  const password = form.get('password') || '';
  const denied = () => show('凭据无效，请检查后重试。',401);
  if (!account || password.length > 256) return denied();
  if (view !== 'password' && form.get('username') !== 'wool') return denied();
  if (view === 'setup') {
    const code = (form.get('code') || '').trim();
    if (!equal(account.setup,await digest(code))) return denied();
  } else {
    const current = view === 'password' ? form.get('current') : password;
    if (!current || !account.verifier || !equal(account.verifier,await derive(current,account.salt))) return denied();
  }
  let {salt,verifier} = account;
  if (view !== 'login') {
    if (Array.from(password).length < 14 || Array.from(password).length > 128 || !password.trim()) {
      return show('密码长度应为 14 至 128 个字符。',400);
    }
    if (password !== form.get('confirm')) return show('两次输入的密码不一致。',400);
    salt = random();
    verifier = await derive(password,salt);
  }
  const token = random();
  const hashed = await digest(token);
  // A single successful write consumes the setup code and rotates both the
  // external session and the server-only native ASP session. Only one device
  // can hold the owner session at a time.
  storage.transactionSync(() => {
    sql.exec(`UPDATE owner_auth SET setup=NULL, salt=?,verifier=?, session=?, expires=?, asp=NULL
      WHERE id=1 AND setup IS ? AND verifier IS ? RETURNING id`,salt,verifier,hashed,
      now+lifetime*1000,account.setup,account.verifier).one();
    sql.exec('DELETE FROM owner_attempts WHERE bucket=?',bucket);
  });
  return redirect('/',token);
}
