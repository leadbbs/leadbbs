// One SQLite-backed forum per Worker. Keep install state, settings, native
// sessions and uploads together across deployments and isolate eviction.
import {ForumBase} from './forum.js';
import bundle from './.site/private.bin';
import {initSite, install, installed} from './installer.js';
import {challenge, digest, elevated, ownerAction, ownerSession, random, rateLimit} from './access.js';
import {checkUpload, MAX_MULTIPART, secureDownload} from './uploads.js';
import {checkMaintenance} from './maintenance.js';

const denied = (status=404) => new Response(null,{status,headers:{'Cache-Control':'no-store'}});
const redirect = path => new Response(null,{status:303,headers:{Location:path,'Cache-Control':'no-store'}});
const management = path => path.startsWith('/manage/') || path.startsWith('/data/backup/');
const login = '/user/login.asp';
const cookie = '__Host-Forum';
const backup = /^\/data\/backup\/leadbbs_\d{14}\.sql$/;
const dynamic = /^\/(?:inc\/(?:templet\/|css\/|style\d\.css|js\/ad\.js|inchtm\/leadbbs\.js)|images\/(?:board|style\/preview|upload\/face)\/|sitemap.*\.xml$)/;
const resource = /\.(?:js|css|ico|gif|jpe?g|bmp|png|svg|ttf|eot|woff2?|swf|mp3|html?|wasm|xml)$/;
const avatar = /^\/temp\/uface_(\d+)\.(?:jpe?g|jpe|gif|png)$/;

// BoardStyle.asp sets this one display preference in JavaScript or via a
// confirmation form. Accept only a single numeric ID with an installed CSS file.
function stylePreference(value, vfs) {
  const id = /^border=(\d|[1-9]\d{3,4})$/.exec(value)?.[1];
  if (!id) return;
  const css = id.length === 1 ? 'style'+id : 'css/'+id.padStart(5,'0');
  if (vfs.hasFile('/www/inc/'+css+'.css')) return 'border='+id;
}

// Revoke the server-side cookie jar too. The redirected board visit starts
// a fresh guest session with the default theme.
function clearForumCookies(response, sql, key) {
  if (key) sql.exec('DELETE FROM web_sessions WHERE token=?',key);
  response.headers.append('Set-Cookie',cookie+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
  response.headers.append('Set-Cookie','__Host-ForumStyle=; Path=/; Secure; SameSite=Lax; Max-Age=0');
  return response;
}

function secure(response, url, owner) {
  const h = response.headers;
  h.delete('X-Forum-Member');
  h.delete('X-Wasm-Bytes');
  h.set('Cache-Control','private, no-store');
  h.set('X-Content-Type-Options','nosniff');
  h.set('Referrer-Policy','same-origin');
  h.set('X-Robots-Tag','noindex, nofollow');
  if (h.has('Location')) {
    const next = new URL(h.get('Location'),url);
    if (next.origin !== url.origin) return denied(403);
    h.set('Location',next.pathname + next.search + next.hash);
  }
  if (!h.get('Content-Type')?.includes('html') || !response.body) return secureDownload(url,response);
  // Classic ASP uses inline scripts and a same-site frame editor.
  h.set('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'self'; form-action 'self'; base-uri 'self'");
  const html = new HTMLRewriter();
  if (url.pathname.toLowerCase() === '/b/b.asp') {
    html.on('head', {element(el) {
      el.append('<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/board.css">',{html:true});
    }});
  }
  return html.on('a[href]', {element(el) {
    const href = el.getAttribute('href');
    if (!/user\/login\.asp/i.test(href)) return;
    if (/action=logout/i.test(href)) {
      if (owner) {
        el.setAttribute('href','/owner/logout');
        el.removeAttribute('onclick');
        el.before('<a href="/owner/password">修改管理员密码</a>　',{html:true});
      }
    } else if (!/action=/i.test(href)) {
      // Always submit the full original form. A popup login targets a hidden iframe.
      el.removeAttribute('onclick');
    }
  }}).transform(response);
}

export class Forum extends ForumBase {
  constructor(ctx,env) {
    super(ctx,env,bundle,null,initSite);
    this.upgrade = env.UPGRADE_V3 === 'yes';
    this.code = env.INSTALL_CODE;
    this.supervisor = installed(ctx,this.vfs,this.upgrade);
    this.prune();
  }

  prune() {
    const sql = this.ctx.storage.sql;
    sql.exec('DELETE FROM web_sessions WHERE expires<=?',Date.now());
    for (const {name} of sql.exec(`SELECT name FROM lead_fs WHERE path GLOB '/sessions/*.g3ses'
       AND name NOT IN (SELECT '/sessions/' || asp || '.g3ses' FROM web_sessions WHERE asp IS NOT NULL
       UNION SELECT '/sessions/' || asp || '.g3ses' FROM owner_auth WHERE asp IS NOT NULL AND expires>?)
       LIMIT 100`,Date.now()).toArray()) this.vfs.removeSession(name);
    this.nextPrune = Date.now()+60000;
  }

  async serve(request) {
    const {storage} = this.ctx;
    const sql = storage.sql;
    const url = new URL(request.url);
    const path = url.pathname.toLowerCase();
    const post = request.method === 'POST';
    if (Date.now() >= this.nextPrune) this.prune();
    if (!this.supervisor) {
      const result = await install(request,this.ctx,this.vfs,this.code, req => super.serve(req));
      if (sql.exec('SELECT id FROM lead_version').toArray().length) {
        this.supervisor = installed(this.ctx,this.vfs,false);
        this.prune();
      }
      return result;
    }
    if (path.startsWith('/install/')) return denied();
    // A fetch for a stylesheet or an uploaded avatar must never rotate a
    // browser session in parallel with a login or logout.
    if (dynamic.test(path) && resource.test(path)) {
      return secure(await super.serve(request),url,false);
    }
    const owner = await ownerSession(request,sql);
    if (path.startsWith('/owner/')) {
      if (path === '/owner/login' && !post) return redirect('/User/Login.asp');
      if (!['/owner/verify','/owner/password','/owner/logout'].includes(path)) return denied();
      return ownerAction(request,sql,owner,path.slice(7));
    }
    const unlocked = elevated(sql,owner);
    if (management(path)) {
      if (!owner) return denied();
      if (!unlocked) return post ? denied(403) : challenge('verify');
      const blocked = await checkMaintenance(request);
      if (blocked) return blocked;
    }
    const signingIn = path === login && !url.searchParams.has('action') ||
      path === '/mini/default.asp' && url.searchParams.get('action') === 'l';
    if (post && signingIn) {
      const form = new URLSearchParams(await request.clone().text());
      if (form.get('user')?.trim().toLowerCase() === this.supervisor.toLowerCase()) {
        return ownerAction(request,sql,owner,'login',form.get('pass') || '');
      }
    }
    if (post && (signingIn || [login, '/user/register.asp','/user/usergetpass.asp'].includes(path)) &&
        await rateLimit(request,sql,path,25)) return denied(429);
    const browserCookies = request.headers.get('Cookie') || '';
    const token = browserCookies.match(/(?:^|;\s*)__Host-Forum=([a-f0-9]{64})(?:;|$)/)?.[1];
    const key = token && await digest(token);
    const logoutPath = path === login && url.searchParams.get('action') === 'logout';
    const logout = post && logoutPath;
    let clear = false;
    if (logout) {
      const form = new URLSearchParams(await request.clone().text());
      clear = form.get('sure') === '1' && form.get('clearck') === '1';
    }
    if (owner && logoutPath) {
      if (!clear) return redirect('/owner/logout');
      return clearForumCookies(await ownerAction(request,sql,owner,'logout'),sql,key);
    }
    if (owner && path === '/user/register.asp') return redirect('/Boards.asp');
    const guest = !owner && key && sql.exec('SELECT * FROM web_sessions WHERE token=? AND expires>?',
      key,Date.now()).toArray()[0];
    const member = owner ? 1 : guest?.member || 0;
    if (avatar.test(path) && (!member || Number(avatar.exec(path)[1]) !== member)) return denied();
    if (post) {
      const upload = await checkUpload(request,member,sql);
      if (upload instanceof Response) return upload;
      request = upload;
    }
    const headers = new Headers(request.headers);
    headers.delete('Cookie');
    const jar = new Map(guest?.cookies ? JSON.parse(guest.cookies) : []);
    if (owner) {
      const {pass} = sql.exec('SELECT Pass AS pass FROM leadbbs_user WHERE ID=1 AND UserName=? COLLATE BINARY',
        this.supervisor).one();
      headers.set('X-Forum-Owner',pass);
      headers.set('X-Forum-Name',this.supervisor);
      if (unlocked) headers.set('X-Forum-Manage','1');
    }
    const session = owner || guest;
    if (session?.asp) jar.set('ASPSESSIONID',session.asp);
    // The browser owns the style across logins and logouts. Discard any old
    // session copy so clearing the cookie restores the forum default.
    jar.delete('leadbbsstyle');
    const forwarded = [...jar].map(([name,v]) => name+'='+v);
    const style = stylePreference(browserCookies.match(/(?:^|;\s*)__Host-ForumStyle=([^;]*)/)?.[1],this.vfs);
    if (style) forwarded.push('leadbbsstyle='+style);
    if (forwarded.length) headers.set('Cookie',forwarded.join('; '));
    if (path === '/') url.pathname = '/Boards.asp';
    const response = await super.serve(new Request(url,{headers,method:request.method,body:request.body}));
    // Let ASP abandon the member session and update its online list first.
    if (clear) return clearForumCookies(redirect('/Boards.asp'),sql,key);
    const cookies = response.headers.getSetCookie();
    response.headers.delete('Set-Cookie');
    for (const item of cookies) {
      const pair = /^([\w-]+)=([^;]*)/.exec(item);
      if (!pair) continue;
      if (pair[1] === 'leadbbsstyle') {
        if (post && path === '/user/boardstyle.asp') {
          const value = stylePreference(pair[2],this.vfs);
          if (value) response.headers.append('Set-Cookie','__Host-ForumStyle='+value+'; Path=/; Secure; SameSite=Lax; Max-Age=31536000');
        }
      } else jar.set(pair[1],pair[2]);
    }
    const asp = jar.get('ASPSESSIONID');
    jar.delete('ASPSESSIONID');
    if (asp && /^[A-Z]{24}$/.test(asp)) {
      if (owner) {
        if (asp !== owner.asp) sql.exec('UPDATE owner_auth SET asp=? WHERE session=?',asp,owner.session);
      } else {
        // Keep ASP cookie contents and session IDs server-side. Replace the
        // public token when the native user changes or the session is reset.
        const id = logout ? 0 : Number(response.headers.get('X-Forum-Member') || member);
        if (id === 1) return denied(403);
        const renew = !guest || id !== member || guest.asp !== asp || logout;
        const next = renew ? random() : token;
        const nextKey = renew ? await digest(next) : key;
        const ttl = id ? 8*3600 : 1800;
        if (renew && guest) sql.exec('DELETE FROM web_sessions WHERE token=?',key);
        sql.exec('INSERT OR REPLACE INTO web_sessions VALUES(?,?,?,?,?)',
          nextKey,asp,id,Date.now()+ttl*1000,JSON.stringify([...jar]));
        response.headers.append('Set-Cookie',cookie+'='+next+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+ttl);
      }
    }
    return secure(response,url,owner);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.toLowerCase();
    const post = request.method === 'POST';
    const local = env.VERSION?.tag === 'local' && ['127.0.0.1','localhost'].includes(url.hostname);
    if (!post && !['HEAD','GET'].includes(request.method)) return denied(405);
    if (!local && (url.protocol !== 'https:' || env.FORUM_HOST && url.host !== env.FORUM_HOST)) {
      if (post) return denied(403);
      url.protocol = 'https:';
      if (env.FORUM_HOST) url.host = env.FORUM_HOST;
      return Response.redirect(url.href,308);
    }
    if (!/^\/[a-z0-9._/-]*$/.test(path) || path.includes('//') ||
        /^\/(?:test|_test|tools|cloudflare|docs|\.git)\//.test(path)) return denied();
    if (post) {
      if (request.headers.get('Origin') !== url.origin) return denied(403);
      const size = Number(request.headers.get('Content-Length') ?? Infinity);
      const cap = path.startsWith('/install/') || path.startsWith('/owner/') || path === login ? 4096 : MAX_MULTIPART;
      if (!Number.isSafeInteger(size) || size > cap) return denied(413);
      if (!/^(?:application\/x-www-form-urlencoded|multipart\/form-data)(?:;|$)/i.test(request.headers.get('Content-Type') || '')) return denied(415);
    }
    if (path.startsWith('/inc/templet/')) return denied();
    if (!post && resource.test(path) && !dynamic.test(path) && !avatar.test(path)) {
      url.pathname = path;
      const asset = await env.ASSETS.fetch(new Request(url,request));
      if (![200,206,304].includes(asset.status)) return denied();
      const h = new Headers(asset.headers);
      h.set('X-Content-Type-Options','nosniff');
      if (env.VERSION?.tag) h.set('X-Forum-Version',env.VERSION.tag);
      return new Response(asset.body,{status:asset.status,headers:h});
    }
    const script = /(?:\.asp|\/)$/.test(path) && !/\/(?:inc|scripts|images|temp|data|upload)\//.test(path);
    const list = /^\/(?:inc\/inchtm\/data_(?:boardlist|goodassort|artileclass)|article\/inc\/cache\/data_blank)\.asp$/.test(path);
    if (!script && !list && !backup.test(path) && !avatar.test(path) &&
        !(dynamic.test(path) && resource.test(path)) &&
        !/^\/owner\/(?:login|password|verify|logout)$/.test(path)) return denied();
    if (management(path) && ![null,'none','same-origin'].includes(request.headers.get('Sec-Fetch-Site'))) return denied(403);
    const headers = new Headers();
    for (const key of ['Cookie','Origin','Referer','Content-Type','User-Agent','X-Requested-With']) {
      if (request.headers.has(key)) headers.set(key,request.headers.get(key));
    }
    headers.set('X-Forum-Client-IP',request.headers.get('CF-Connecting-IP') || '127.0.0.1');
    const start = Date.now();
    try {
      const result = await env.FORUM.getByName('leadbbs').fetch(new Request(url,{
        headers,method:post ? 'POST':'GET',body:request.body,redirect:'manual'
      }));
      const h = new Headers(result.headers);
      h.set('Server-Timing','forum;dur='+(Date.now()-start));
      if (env.VERSION?.tag) h.set('X-Forum-Version',env.VERSION.tag);
      return new Response(request.method === 'HEAD' ? null : result.body,{status:result.status,headers:h});
    } catch {
      return denied(503);
    }
  }
};
