import {ownerPage} from './access-pages.js';

const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
export const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))));
export const equal = (a,b) => a.length === b.length && crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b));
const lifetime = 8 * 3600;
const cookie = '__Host-LeadBBS';
export const headers = {
  'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'private, no-store',
  'Referrer-Policy':'same-origin', 'X-Content-Type-Options':'nosniff',
  'X-Robots-Tag':'noindex, nofollow',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};

export function initAuth(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS owner_auth (
    id INTEGER PRIMARY KEY CHECK(id=1), setup TEXT, salt TEXT, verifier TEXT,
    session TEXT, expires INTEGER, asp TEXT)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS owner_attempts (
    bucket TEXT PRIMARY KEY, started INTEGER NOT NULL, attempts INTEGER NOT NULL)`);

}

export async function derive(password, salt) {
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

export async function rateLimit(request, sql, action, cap) {
  const now = Date.now();
  const ip = request.headers.get('X-Forum-Client-IP') || 'unknown';
  sql.exec('DELETE FROM owner_attempts WHERE started<=?', now - 300000);
  return !allowed(sql,action,now,cap * 30) ||
         !allowed(sql,action + await digest(ip),now,cap);
}

export function validPassword(text) {
  const n = Array.from(text).length;
  return n >= 14 && n <= 128 && !!text.trim();
}

export function challenge(view, message='', status=200) {
  return new Response(ownerPage(view,message),{status,headers});
}

export function elevated(sql, owner) {
  return !!owner && !!sql.exec('SELECT 1 FROM admin_grant WHERE session=? AND expires>?',
    owner.session, Date.now()).toArray().length;
}

// The supervisor signs in through the same ASP form as members. Its password
// verifier never goes through the legacy ASP password or recovery system.
export async function ownerAction(request, sql, owner, view, password) {
  if (view !== 'login' && !owner) return new Response(null, {status:404,headers});
  if (request.method === 'GET') return challenge(view);
  if (view === 'logout') {
    sql.exec('UPDATE owner_auth SET session=NULL,asp=NULL,expires=NULL WHERE id=1');
    sql.exec('DELETE FROM admin_grant');
    return redirect('/Boards.asp','');
  }
  if (await rateLimit(request,sql,'operator',10)) return new Response(null,{status:429,headers});
  const form = view === 'login' ? null : new URLSearchParams(await request.text());
  const current = password ?? form.get(view === 'verify' ? 'password' : 'current');
  const row = sql.exec('SELECT salt,verifier FROM owner_auth WHERE id=1').one();
  if (!current || !equal(row.verifier, await derive(current,row.salt))) {
    if (view === 'login') return redirect('/User/Login.asp?action=err&err=' + encodeURIComponent('用户名或密码错误'));
    return challenge(view,'密码错误，请重试。',401);
  }
  if (view === 'verify') {
    sql.exec('INSERT OR REPLACE INTO admin_grant VALUES (1,?,?)',owner.session,Date.now()+900000);
    return redirect('/manage/default.asp');
  }
  let {salt, verifier} = row;
  if (view === 'password') {
    const value = form.get('password') || '';
    if (!validPassword(value) || value !== form.get('confirm')) {
      return challenge(view,'新密码应为 14 至 128 个字符，两次输入必须相同。',400);
    }
    salt = random();
    verifier = await derive(value,salt);
  }
  const token = random();
  sql.exec('DELETE FROM admin_grant');
  sql.exec('UPDATE owner_auth SET salt=?, verifier=?,session=?, expires=?,asp=NULL WHERE id=1',
    salt,verifier,await digest(token),Date.now()+lifetime*1000);
  const response = redirect('/Boards.asp',token);
  response.headers.append('Set-Cookie','__Host-Forum=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');
  return response;
}
