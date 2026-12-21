// Guests see sanitized ASP views. The Durable Object handles authentication
// before it lets the only owner use the native editor and control panel.
import {ForumBase} from './forum.js';
import {title, topic, miniTopic, topicLinks} from './demo-topic.js';
import {seedOwner} from './owner-seed.js';
import {authPage,initAuth,ownerSession} from './owner-auth.js';
import {nativeRoute,nativeResponse,allowedNativeRequest} from './owner-routes.js';
import bundle from './.stage/private.bin';
import fixture from './.stage/seed.txt';

const stylesheet = '/demo.css?v=3';
const board = '/b/b.asp?B=100';
const pages = new Map([
  ['/', '/Boards.asp'], ['/boards.asp', '/Boards.asp'], ['/default.asp','/Boards.asp'],
  [miniTopic.toLowerCase(), topic], ['/a/a.asp?b=100&id=1', topic],
  ['/mini/default.asp', '/Boards.asp'], ['/mini/default.asp?action=b&b=100', board]
]);

// Build the query afresh. Only numeric board, topic and page identifiers
// are ever forwarded to the public ASP views.
function readPage(key) {
  if (pages.has(key)) return pages.get(key);
  const m = /^\/(a\/a|b\/b)\.asp\?b=([1-9]\d{0,9})(?:&id=([1-9]\d{0,9}))?(?:&page=([1-9]\d{0,4}))?(?:&lastpage=1)?$/.exec(key);
  if (!m || (m[1] === 'a/a') !== Boolean(m[3])) return;
  return '/' + m[1] + '.asp?B=' + m[2] + (m[3] ? '&ID='+m[3] : '') + (m[4] ? '&page='+m[4] : '');
}

export class Forum extends ForumBase {
  constructor(ctx, env) {
    super(ctx,env,bundle,fixture,sql => {
      seedOwner(sql);
      initAuth(sql,env.OWNER_SETUP_HASH);
    });
    this.pruneSessions();
  }

  pruneSessions() {
    const sql = this.ctx.storage.sql;
    const active = sql.exec('SELECT asp FROM owner_auth WHERE expires>?',Date.now()).toArray()[0]?.asp;
    for (const {name} of sql.exec("SELECT name FROM lead_fs WHERE path GLOB '/sessions/*.g3ses'").toArray()) {
      if (name !== '/sessions/'+active+'.g3ses' && name !== '/sessions/'+this.guest+'.g3ses') {
        this.vfs.removeSession(name);
      }
    }
  }

  async serve(request) {
    const url = new URL(request.url);
    const storage = this.ctx.storage;
    const sql = storage.sql;
    const session = await ownerSession(request,sql);
    if (url.pathname.startsWith('/owner/')) {
      const response = await authPage(request,storage,session);
      if (response.status === 303 && request.method === 'POST') this.pruneSessions();
      return response;
    }
    const ownerRoute = nativeRoute(url);
    if (ownerRoute && !session) return denied();
    const path = readPage((url.pathname+url.search).toLowerCase());
    if (!ownerRoute && !path) return denied();
    if (path?.startsWith('/a/')) {
      const ids = new URL(path,url).searchParams;
      if (!sql.exec('SELECT 1 FROM leadbbs_announce WHERE BoardID=? AND ID=? AND ParentID=0',
          +ids.get('B'),+ids.get('ID')).toArray().length) return denied();
    }
    const headers = new Headers();
    if (ownerRoute) {
      // This value is unique to the SQLite instance. ASP validates it
      // through CheckPass and still enforces the configured supervisor.
      const {Pass} = sql.exec("SELECT Pass FROM leadbbs_user WHERE ID=1 AND UserName='wool'").one();
      headers.set('X-Forum-Owner',Pass);
      headers.set('X-Forum-Client-IP','192.0.2.2');
      if (session.asp) headers.set('Cookie','ASPSESSIONID=' + session.asp);
      if (request.headers.has('Content-Type')) headers.set('Content-Type',request.headers.get('Content-Type'));
      headers.set('Referer',url.origin+'/');
    } else {
      headers.set('X-Forum-Client-IP','192.0.2.1');
      if (this.guest) headers.set('Cookie','ASPSESSIONID=' + this.guest);
    }
    const target = ownerRoute ? url : new URL(path,'https://leadbbs.net');
    const result = await super.serve(new Request(target, {
      method:ownerRoute ? request.method : 'GET', headers, body:request.body
    }));
    for (const cookie of result.headers.getSetCookie()) {
      const id = cookie.match(/^ASPSESSIONID=([A-Z]{24})/)?.[1];
      if (!id) continue;
      if (ownerRoute) sql.exec('UPDATE owner_auth SET asp=? WHERE session=?',id,session.session);
      else this.guest = id;
    }
    if (ownerRoute) return nativeResponse(result,url);
    if (session) result.headers.set('X-Forum-Signed-In','1');
    return result;
  }
}

function nav(path, signedIn) {
  const params = new URL(path,'https://leadbbs.net').searchParams;
  const b = params.get('B') || '100';
  const id = params.get('ID');
  const forum = '<nav><a href="/">LeadBBS 论坛</a>　›　<a href="/b/b.asp?B='+b+'">版面</a></nav>';
  if (!signedIn) return forum + '<a href="/owner/login">登录</a>';
  return forum + '<nav class="owner-actions"><a href="/a/a2.asp?B='+b+'">发新帖</a>' +
    (id ? '<a href="/a/a2.asp?B='+b+'&amp;ID='+id+'">回复</a><a href="/a/EditAnnounce.asp?B='+b+'&amp;ID='+id+'">编辑</a>' : '') +
    '<a href="/manage/default.asp">管理中心</a><a href="/owner/password">wool</a><a href="/owner/logout">退出</a></nav>';
}

const common = {
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};

function render(response, path, elapsed) {
  const headers = new Headers(common);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('Server-Timing', 'forum;dur=' + elapsed + ';desc="Durable Object round trip"');
  if (response.headers.has('X-ASP-Program')) headers.set('X-ASP-Program', 'precompiled');
  headers.set('X-Wasm-Bytes', response.headers.get('X-Wasm-Bytes'));
  const html = new Response(response.body, {headers});
  const rewriter = new HTMLRewriter();
  for (const selector of [
    'script', 'iframe', 'form', 'input', 'button', 'textarea', 'select', 'object',
    'embed', 'base', 'meta', '.head_sty', '.a_post_image', '.layer_iteminfo',
    '.layer_onclickitem', '.a_topicad', '.ld_share', '.a_box_list', '.a_floor .layerico',
    '.a_ancinfo a', '.layerico', '.b_edit_boardinfo', '.post', '.elist', '.bottom_ad',
    '.return_top_layout', '.content_side_box:first-child', '.b_assort .clicktext',
    '#followAssort', '#follow0', '.pagebottom .version', '.createtime div'
  ]) rewriter.on(selector, {element: el => el.remove()});

  return rewriter
    .on('*', {element(el) {
      for (const [attr] of [...el.attributes]) {
        if (/^on|^target$|^srcset$/i.test(attr)) el.removeAttribute(attr);
      }
    }})
    .on('.a_content [id^="Content"]', {element(el) {
      if (!response.headers.has('X-Forum-Signed-In')) return;
      const id = el.getAttribute('id')?.match(/^Content(\d{1,10})$/)?.[1];
      const params = new URL(path,'https://leadbbs.net').searchParams;
      if (id && id !== params.get('ID')) {
        el.after('<a class="owner-edit" href="/a/EditAnnounce.asp?B='+params.get('B')+'&amp;ID='+id+'">编辑回复</a>',{html:true});
      }
    }})
    .on('title', {element: el => el.setInnerContent((path === topic ? title + ' · ' :
      path.startsWith('/b/') ? '综合讨论 · ' : '') + 'LeadBBS 论坛')})
    .on('head', {element(el) {
      el.prepend('<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">', {html:true});
      el.append('<link rel="stylesheet" href="' + stylesheet + '"><link rel="icon" href="/images/state/tpc.gif">', {html:true});
    }})
    .on('link', {element(el) { el.setAttribute('href','/inc/css/01002.css'); }})
    .on('img', {element(el) {
      // The mini index aliases the forum root, which emits relative images.
      const src = el.getAttribute('src');
      if (src?.startsWith('images/')) el.setAttribute('src', '/' + src);
    }})
    .on('a', {element(el) {
      const href = el.getAttribute('href');
      if (href == null) return;
      if (path === topic && topicLinks.includes(href)) {
        el.setAttribute('rel', 'noopener noreferrer');
        return;
      }
      const dest = new URL(href.replaceAll('&amp;', '&'), 'https://demo.invalid' + path);
      const key = (dest.pathname + dest.search).toLowerCase().replace(/&lastpage=1$/, '');
      const target = readPage(key);
      if (href === '' || key === '/boards.asp?assort=100') el.setAttribute('href', '/');
      else if (target) el.setAttribute('href', target);
      else el.removeAttribute('href');
    }})
    .on('.head_top', {element(el) {
      el.setInnerContent(nav(path, response.headers.has('X-Forum-Signed-In')), {html:true});
    }})
    // Preserve the original PageExeCuteInfo text and query count. Cloudflare
    // may freeze Timer during CPU work, so also show the measured object call.
    .on('.pagebottom .copyright', {element(el) {
      el.setInnerContent('<a href="/">论坛首页</a>　·　LeadBBS 9.2　·　AxonASP on Cloudflare Workers', {html:true});
    }})
    .on('.createtime', {element(el) {
      el.setAttribute('title', 'LeadBBS ASP Timer. The Workers clock advances during I/O.');
      el.append('<span title="Worker to Durable Object and back"> · Worker round trip: ' + elapsed + ' ms</span>', {html:true});
    }})
    .transform(html);
}

const denied = () => new Response(null,{status:404,headers:common});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    const local = env.VERSION?.tag === 'local' && ['127.0.0.1','localhost'].includes(url.hostname);
    const isSite = url.origin === 'https://leadbbs.net' || local;
    const read = ['GET','HEAD'].includes(method);
    if (!local && url.protocol !== 'https:') {
      if (!read) return denied();
      url.protocol = 'https:';
      return Response.redirect(url.href,308);
    }
    const pathname = url.pathname.toLowerCase();
    const path = read && readPage(pathname + url.search.toLowerCase());
    const auth = url.pathname.startsWith('/owner/');
    const privileged = auth || nativeRoute(url);
    if (privileged && !auth && !allowedNativeRequest(url,method)) return denied();
    let response;
    if (privileged || path) {
      if (privileged && !isSite) {
        if (pathname === '/owner/login' && read) return Response.redirect('https://leadbbs.net/owner/login',302);
        return denied();
      }
      if (privileged && request.method === 'POST') {
        if (request.headers.get('Origin') !== url.origin) return new Response(null,{status:403});
        const bytes = Number(request.headers.get('Content-Length') ?? Infinity);
        if (!Number.isSafeInteger(bytes) || bytes > (auth ? 4096 : 512 * 1024)) {
          return new Response(null,{status:413});
        }
      } else if (!read) return denied();
      if (privileged && !auth && !['none','same-origin',null].includes(request.headers.get('Sec-Fetch-Site'))) return denied();
      const headers = new Headers();
      if (isSite) {
        for (const name of ['Cookie','Origin','Content-Type']) {
          if (request.headers.has(name)) headers.set(name,request.headers.get(name));
        }
        headers.set('X-Forum-Client-IP',request.headers.get('CF-Connecting-IP') || 'unknown');
      }
      try {
        const start = Date.now();
        const data = await env.FORUM.getByName('leadbbs').fetch(new Request(url, {
          method:read ? 'GET' : 'POST',headers,body:request.body,redirect:'manual'
        }));
        if (privileged) response = new Response(data.body,data);
        else if (data.status === 404) return denied();
        else if (data.status !== 200) throw new Error('Render failed');
        else response = render(data,path,Math.max(0, Date.now()-start));
      } catch {
        return new Response('Forum temporarily unavailable',{status:503,headers:common});
      }
    } else if (read && (!url.search || pathname + url.search === stylesheet || /^\?ver=\d{1,12}(?:\.\d{1,6})?$/i.test(url.search)) &&
        (/^\/(images|inc|a|manage)\/[a-z0-9_./-]+\.(png|gif|jpg|jpeg|ico|bmp|css|ttf|woff|eot|svg|js)$/.test(pathname) || pathname === '/demo.css')) {
      url.pathname = pathname;
      url.search = '';
      const asset = await env.ASSETS.fetch(new Request(url));
      if (asset.status !== 200) return denied();
      const headers = new Headers(common);
      headers.set('Content-Type',asset.headers.get('Content-Type'));
      headers.set('Cache-Control','public, max-age=3600');
      response = new Response(asset.body,{headers});
    } else return denied();
    if (env.VERSION?.tag) response.headers.set('X-Demo-Version',env.VERSION.tag);
    return method === 'HEAD' ? new Response(null,{status:response.status,headers:response.headers}) : response;
  }
};
