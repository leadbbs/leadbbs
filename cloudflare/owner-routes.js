// These are the only native editor and control-panel entry points.
// All are reached through the same authenticated object as the password form.
const native = new Set([
  '/a/a2.asp','/a/editannounce.asp','/a/emot.asp',
  '/a/edit/icon.asp','/a/edit/img.asp','/a/edit/media.asp','/a/edit/symbol.asp','/a/edit/table.asp',
  '/user/number.asp','/manage/default.asp',
  '/manage/forumboard/forumboardmanage.asp','/manage/forumboard/forumboardjoin.asp',
  '/manage/forumboard/forumboardmodify.asp','/manage/forumboard/forumboardassort.asp',
  '/manage/forumcategory/forumcategorymanage.asp'
]);

export function nativeRoute(url) {
  return native.has(url.pathname.toLowerCase());
}

// Native forms also read some fields from Request.QueryString. Limit reads
// to display parameters and require the same-origin POST path for changes.
export function allowedNativeRequest(url, method) {
  const path = url.pathname.toLowerCase();
  const query = url.search.toLowerCase();
  if (method === 'POST') {
    return !query && (path === '/a/a2.asp' || path === '/a/editannounce.asp' ||
      path.startsWith('/manage/forum'));
  }
  if (method !== 'GET') return false;
  if (path === '/a/a2.asp') return /^\?b=\d{1,10}(?:&id=\d{1,10})?$/.test(query);
  if (path === '/a/editannounce.asp') return /^\?b=\d{1,10}&id=\d{1,10}$/.test(query);
  if (!query) return true;
  if (path === '/manage/default.asp') return query === '?action=info';
  if (path.startsWith('/manage/forum')) {
    return /^\?(?:action=join|(?:action=edit&)?gbl_modifyid=\d{1,10}|action=modify&id=\d{1,10})$/.test(query);
  }
  return /^\/a\/(edit\/|emot)/.test(path) && /^\?[a-z0-9_.=&-]{1,128}$/.test(query);
}

export function nativeResponse(result, url) {
  const headers = new Headers({
    'Content-Type': result.headers.get('Content-Type') || 'text/html; charset=utf-8',
    'Cache-Control':'private, no-store', 'Referrer-Policy':'same-origin',
    'X-Content-Type-Options':'nosniff', 'X-Robots-Tag':'noindex, nofollow',
    'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'"
  });
  const dest = result.headers.get('Location');
  if (dest) {
    const next = new URL(dest,url);
    if (next.origin !== url.origin) return new Response(null,{status:403});
    headers.set('Location', next.pathname + next.search + next.hash);
  }
  // Keep every native cookie within the Durable Object. Only the Worker's
  // own login and logout endpoints may issue a browser session.
  const response = new Response(result.body,{headers,status:result.status});
  if (!headers.get('Content-Type').includes('html') || !result.body) return response;
  const rewriter = new HTMLRewriter()
    .on('script[src]', {element(el) {
      const src = new URL(el.getAttribute('src'), url);
      if (src.origin !== url.origin || src.pathname.toLowerCase() === '/inc/css/01002.js') el.remove();
    }})
    .on('a', {element(el) {
      const href = el.getAttribute('href') || '';
      if (url.pathname.toLowerCase().startsWith('/manage/') && !href.startsWith('javascript:')) {
        const destination = new URL(href, url);
        if (destination.pathname.toLowerCase().startsWith('/manage/') &&
            (!nativeRoute(destination) || !allowedNativeRequest(destination,'GET'))) {
          el.remove();
          return;
        }
      }
      if (/user\/login\.asp\?action=logout/i.test(href)) el.setAttribute('href','/owner/logout');
      else if (/^https?:/i.test(href) && new URL(href).origin !== url.origin) el.removeAttribute('href');
    }});
  if (url.pathname.toLowerCase() === '/manage/default.asp') {
    // Hide controls for modules which aren't packaged on this site.
    rewriter.on('img', {element(el) {
      const src = el.getAttribute('src') || '';
      if (/images\/(?:temp\/|style\/(?!extend\/01002\/))/i.test(src)) el.remove();
    }}).on('a', {element(el) {
      if (/sitemanage\/siteinfo\.asp/i.test(el.getAttribute('href') || '')) el.remove();
    }}).on('.top_control a', {element(el) {
      if (!/^nav_assort_[123]$/.test(el.getAttribute('id'))) el.remove();
    }}).on('.frame_leftcontent a, .top_userinfo a', {element(el) {
      const path = new URL(el.getAttribute('href') || '', url);
      if (!nativeRoute(path) && !['/boards.asp','/owner/logout'].includes(path.pathname.toLowerCase())) el.remove();
    }});
  }
  if (url.pathname.toLowerCase().startsWith('/a/')) {
    rewriter.on('.head_top', {element(el) {
      el.setInnerContent('<a href="/">LeadBBS 论坛</a>　·　<a href="/manage/default.asp">管理中心</a>　·　<a href="/owner/password">wool</a>　·　<a href="/owner/logout">退出</a>',{html:true});
    }}).on('.pagebottom .copyright', {element(el) {
      el.setInnerContent('<a href="/">论坛首页</a>　·　LeadBBS 9.2　·　AxonASP on Cloudflare Workers',{html:true});
    }});
  }
  return rewriter.transform(response);
}
