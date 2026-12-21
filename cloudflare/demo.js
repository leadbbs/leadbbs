// Public, read-only guest demo. Separate script, object namespace and database.
// Only three fixed requests ever reach ASP. No visitor input reaches the VM.
import {ForumBase, routeForum} from './forum.js';
import {seedDemoTopic, title, topic, miniTopic, topicLinks} from './demo-topic.js';
import bundle from './.stage/private.bin';
import fixture from './.stage/seed.txt';

export class Forum extends ForumBase {
  constructor(ctx, env) {
    super(ctx, env, bundle, fixture, seedDemoTopic);
  }

  async serve(request) {
    // One anonymous reader for all renders. This cookie stays inside the object.
    if (this.session) request = new Request(request, {headers: {cookie: this.session}});
    const response = await super.serve(request);
    for (const cookie of response.headers.getSetCookie()) {
      const match = cookie.match(/^ASPSESSIONID=[A-Z]{24}/);
      if (match) this.session = match[0];
    }
    return response;
  }
}

const stylesheet = '/demo.css?v=2';
const board = '/b/b.asp?B=100';
const pages = new Map([
  ['/', '/Boards.asp'], ['/boards.asp', '/Boards.asp'],
  [board.toLowerCase(), board], [topic.toLowerCase(), topic],
  [miniTopic.toLowerCase(), topic], ['/a/a.asp?b=100&id=1', topic],
  ['/mini/default.asp', '/Boards.asp'], ['/mini/default.asp?action=b&b=100', board]
]);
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
    'embed', 'base', 'meta', '.head_sty', '.a_post_image', '.j_page', '.layer_iteminfo',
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
    .on('title', {element: el => el.setInnerContent((path === topic ? title + ' · ' :
      path === board ? '综合讨论 · ' : '') + 'LeadBBS 论坛')})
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
      const target = pages.get(key);
      if (href === '' || key === '/boards.asp?assort=100') el.setAttribute('href', '/');
      else if (target) el.setAttribute('href', target);
      else el.removeAttribute('href');
    }})
    .on('.head_top', {element(el) {
      el.setInnerContent('<nav><a href="/">LeadBBS 论坛</a>　›　<a href="' + board + '">综合讨论</a></nav><span>只读演示 · Read-only demo</span>', {html:true});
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const denied = () => new Response(null, {status: 404, headers: common});
    if (!['GET', 'HEAD'].includes(request.method)) return denied();
    const pathname = url.pathname.toLowerCase();
    const path = pages.get(pathname + url.search.toLowerCase());
    // Let returning visitors get the new mobile byline immediately.
    if (pathname + url.search === stylesheet) url.search = '';
    let response;
    if (path) {
      try {
        const start = Date.now();
        const data = await routeForum(new Request('https://demo.invalid' + path), env, '192.0.2.1');
        if (data.status !== 200) throw new Error('Render failed');
        response = render(data, path, Math.max(0, Date.now() - start));
      } catch (error) { console.error(String(error));
        return new Response('Forum temporarily unavailable', {status:503, headers:common});
      }
    } else if (!url.search && (/^\/(images|inc)\/[a-z0-9_./-]+\.(png|gif|jpg|css|ttf|woff|eot|svg)$/.test(pathname) || pathname === '/demo.css')) {
      url.pathname = pathname;
      const asset = await env.ASSETS.fetch(new Request(url));
      if (asset.status !== 200) return denied();
      const headers = new Headers(common);
      headers.set('Content-Type', asset.headers.get('Content-Type'));
      headers.set('Cache-Control', 'public, max-age=3600');
      response = new Response(asset.body, {headers});
    } else return denied();
    if (env.VERSION?.tag) response.headers.set('X-Demo-Version', env.VERSION.tag);
    return request.method === 'HEAD' ? new Response(null, {headers:response.headers}) : response;
  }
};
