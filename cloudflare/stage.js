// Private guest-only staging. Configure assets.run_worker_first so the same
// gate also covers requests that would otherwise go directly to static assets.
import { ForumBase, routeForum } from './forum.js';
import bundle from './.stage/private.bin';
import fixture from './.stage/seed.txt';

export class Forum extends ForumBase {
  constructor(ctx, env) {
    super(ctx, env, bundle, fixture);
  }
}

const encoder = new TextEncoder();

function authorized(request, token) {
  if (typeof token !== 'string' || token.length < 32 || /\s/.test(token)) return false;
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return false;
  const supplied = encoder.encode(auth.slice(7));
  const expected = encoder.encode(token);
  return supplied.length === expected.length && crypto.subtle.timingSafeEqual(supplied, expected);
}

function guestRoute({pathname, search}) {
  switch (pathname.toLowerCase()) {
    case '/':
    case '/index.asp':
    case '/default.asp':
    case '/boards.asp':
    case '/images/blank.gif':
    case '/images/logo.gif':
      return !search;
    case '/b/b.asp':
      return /^\?b=\d{1,10}(?:&page=\d{1,4})?$/i.test(search);
    case '/a/a.asp':
      return /^\?b=\d{1,10}&id=\d{1,12}(?:&page=\d{1,4})?$/i.test(search);
    case '/inc/css/01002.css':
    case '/inc/js/common.js':
    case '/inc/js/jquery.js':
    case '/inc/js/boardlist.js':
      return !search || /^\?ver=\d{1,12}$/i.test(search);
    default:
      return false;
  }
}

function privateResponse(response, method) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(method === 'HEAD' ? null : response.body, {status: response.status, headers});
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    const denied = () => privateResponse(new Response(null, {status: 404}), method);
    if (url.protocol !== 'https:' || !['GET', 'HEAD'].includes(method) ||
        !authorized(request, env.STAGING_TOKEN)) return denied();

    if (!guestRoute(url)) return denied();

    // Never forward the bearer token, forwarding headers, or forum login cookies.
    const headers = new Headers();
    const session = request.headers.get('Cookie')?.match(/(?:^|;\s*)(ASPSESSIONID=[A-Z]{24})(?:;|$)/);
    if (session) headers.set('Cookie', session[1]);
    const guest = new Request(url, {method, headers});
    const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
    try {
      return privateResponse(await routeForum(guest, env, ip), method);
    } catch {
      return privateResponse(new Response(null, {status: 503}), method);
    }
  }
};
