import './.build/wasm_exec.js';
import wasm from './.build/forum.wasm';
import { leadSQL } from './sql.js';
import { installFS } from './fs/index.js';
import { unpack } from './files.js';

function database(storage, fixture, migrate) {
  const sql = storage.sql;
  storage.transactionSync(() => {
    if (fixture == null) return migrate(sql);
    sql.exec('CREATE TABLE IF NOT EXISTS lead_version (id INTEGER PRIMARY KEY)');
    if (!sql.exec('SELECT id FROM lead_version').toArray().length) {
      for (const statement of JSON.parse(fixture)) sql.exec(statement);
      sql.exec('INSERT INTO lead_version VALUES(1)');
    }
    migrate?.(sql);
  });
  return (query, params) => leadSQL(sql, query, params);
}

const backup = /^\/data\/backup\/leadbbs_\d{14}\.sql$/i;
const mime = {
  gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', xml: 'application/xml',
  txt: 'text/plain', zip: 'application/zip', rar: 'application/vnd.rar'
};

// One forum per Worker, hence a single Go runtime, ASP Application and SQL binding.
export class ForumBase {
  constructor(ctx, env, bundle, fixture, migrate) {
    this.ctx = ctx;
    this.trace = env.TRACE;
    if (this.trace) console.log('Starting AxonASP');
    globalThis.leadSQL = database(ctx.storage, fixture, migrate);
    // Only the build's trusted data module supplies bytecode. Never consult
    // the mutable filesystem or request body for a compiled program.
    const files = [];
    this.compiled = new Map();
    for (const [path, bytes] of unpack(bundle)) {
      if (path.startsWith('/bytecode/')) this.compiled.set(path.slice(9), bytes);
      else files.push([path, bytes]);
    }
    this.vfs = installFS(files, ctx.storage, env.UPLOADS);
    const go = new Go();
    this.instance = new WebAssembly.Instance(wasm, go.importObject);
    go.run(this.instance);
  }

  async fetch(request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      try {
        const path = new URL(request.url).pathname;
        if (this.trace) console.log(request.method, path);
        const response = await this.serve(request);
        if (this.trace) console.log(response.status, path, this.instance.exports.mem.buffer.byteLength);
        return response;
      } catch (error) {
        console.error('ASP', new URL(request.url).pathname, String(error));
        return new Response('ASP execution failed', {status: 500});
      }
    });
  }

  async serve(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    const headersIn = new Headers(request.headers);
    const remoteAddr = headersIn.get('X-Forum-Client-IP') || '0.0.0.0';
    headersIn.delete('X-Forum-Client-IP');
    if (backup.test(path)) {
      const result = await leadRequest({
        method: 'GET', url: new URL('/manage/Database/AuthorizeBackup.asp', request.url).href,
        headers: Object.fromEntries(headersIn), remoteAddr
      });
      if (result.status !== 200 || new TextDecoder().decode(result.body).trim() !== 'allow') {
        return new Response(null, {status: 403});
      }
      const dump = this.vfs.read('/www' + path);
      return dump ? new Response(dump, {headers: {
        'Cache-Control': 'private, no-store', 'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="' + path.split('/').pop() + '"'
      }}) : new Response(null, {status: 404});
    }
    if (!/\.asp$|\/$/i.test(path)) {
      const body = this.vfs.read('/www' + path);
      const type = mime[path.split('.').pop().toLowerCase()];
      if (!body || !type) return new Response(null, {status: 404});
      return new Response(body, {headers: {'Content-Type': type, 'X-Content-Type-Options': 'nosniff'}});
    }
    const input = {
      method: request.method, url: request.url, headers: Object.fromEntries(headersIn),
      body: new Uint8Array(await request.arrayBuffer()), remoteAddr
    };
    const file = '/www' + path.toLowerCase();
    const compiled = this.compiled.get(file);
    if (compiled) {
      const error = leadGuestProgram(file, compiled);
      if (error) throw new Error(error);
      this.compiled.delete(file);
    }
    let result;
    try {
      result = await leadRequest(input);
    } finally {
      // Even a failed ASP request may have replaced a generated include.
      for (const file of this.vfs.changed()) {
        if (/\.asp$/i.test(file)) leadInvalidate(file);
      }
    }
    const {body, headers, status} = result;
    await this.vfs.flush();
    const out = new Headers();
    for (const [name, values] of Object.entries(headers)) {
      if (/^(?:connection|transfer-encoding|content-length)$/i.test(name)) continue;
      for (const value of values) out.append(name, value);
    }
    if (compiled) out.set('X-ASP-Program', 'precompiled');
    out.set('X-Wasm-Bytes', String(this.instance.exports.mem.buffer.byteLength));
    return new Response(request.method === 'HEAD' || [204,205,304].includes(status) ? null : body,
      {status, headers: out});
  }
}

export async function routeForum(request, env, remoteAddr) {
  const url = new URL(request.url);
  let path;

  try { path = decodeURIComponent(url.pathname).toLowerCase(); }
  catch { return new Response(null, {status: 400}); }
  if (path.includes('\\') || path.split('/').includes('..') || path.includes('\0')) {
    return new Response(null, {status: 400});
  }
  const dynamic = /\.asp$|\/$|^\/(?:temp\/|(?:article\/)?images\/(?:upload|temp|board|style\/preview)\/|inc\/(?:templet\/|css\/|js\/ad\.js)|sitemap.*\.xml$)/;
  if (!dynamic.test(path) && !backup.test(path)) {
    url.pathname = url.pathname.toLowerCase();
    return env.ASSETS.fetch(new Request(url, request));
  }
  if (/^\/(?:temp|(?:article\/)?images)\/.*\.asp$/.test(path)) return new Response(null, {status: 404});
  const internal = new Request(request);
  internal.headers.set('X-Forum-Client-IP', remoteAddr);
  return env.FORUM.getByName('leadbbs').fetch(internal);
}
