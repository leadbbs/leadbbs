// Run with node host/test.mjs from cloudflare/ after building forum.wasm.
// Inject ASP programs into the private bundle in a disposable test
// instance. These scripts never appear in the development site's filesystem.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalForum } from '../local.mjs';
import * as ado from '../ado/test.mjs';

function bundle(files) {
  const parts = [];
  for (const [name, source] of Object.entries(files)) {
    const path = Buffer.from('/www/' + name);
    const data = Buffer.from(source);
    const header = Buffer.alloc(6);
    header.writeUInt16LE(path.length);
    header.writeUInt32LE(data.length, 2);
    parts.push(header, path, data);
  }
  return Buffer.concat(parts);
}

const fixture = bundle({
  'include.asp': '<% Response.Write Request.QueryString("hello") & "/" %>',
  'host.asp': `<!--#include file="Include.asp"--><%
    Session("views") = CInt(0 & Session("views")) + 1
    Application("visits") = CInt(0 & Application("visits")) + 1
    Response.Cookies("test") = "ok"
    Response.Write Request.Form("msg") & "/" & Session("views") & "/" & Application("visits")
  %>`,
  'redirect.asp': '<% Response.Redirect "/host.asp" %>',
  'cache.asp': '<!--#include file="Generated.asp"-->',
  'generated.asp': 'first',
  'rewrite.asp': `<%
    Set fs = Server.CreateObject("Scripting.FileSystemObject")
    Set file = fs.CreateTextFile(Server.MapPath("/generated.asp"), True)
    file.Write "second"
    file.Close
    Response.Write "saved"
  %>`,
  // A different branch order must not reuse another VM's native method IDs.
  'dispatch.asp': `<%
    If Request.QueryString("branch") = "extra" Then
      Set fs = Server.CreateObject("Scripting.FileSystemObject")
      Set other = Server.CreateObject("Scripting.Dictionary")
      Set stream = Server.CreateObject("ADODB.Stream")
    End If
    Response.Write Server.MapPath("/photo.jpg")
  %>`,
  'lock.asp': '<% Application.Lock : Application.Lock : Response.Write "locked" : Response.End %>',
  'locks.asp': '<% Response.Write Application.GetLockCount() %>',
  'logout.asp': '<% Session.Abandon %>',
  ...ado.files
});

async function visit(mf, expected, cookie = '') {
  const res = await mf.dispatchFetch('http://localhost/Host.asp?hello=world', {
    method: 'POST',
    headers: {cookie, 'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({msg: '你好'}).toString()
  });
  assert.equal(res.status, 200);
  assert.equal((await res.text()).trim(), 'world/你好/' + expected);
  const cookies = res.headers.getSetCookie();
  assert.ok(cookies.some(s => s.startsWith('test=ok;')));
  const session = cookies.find(s => s.startsWith('ASPSESSIONID='));
  assert.match(session, /^ASPSESSIONID=[A-Z]{24};/);
  return session.split(';')[0];
}

const persist = mkdtempSync(join(tmpdir(), 'leadbbs-host-'));
let mf;
try {
  mf = createLocalForum({persist, bundle: fixture});
  const session = await visit(mf, '1/1');
  assert.equal(await visit(mf, '2/2', session), session);
  assert.notEqual(await visit(mf, '1/3'), session);
  const redirect = await mf.dispatchFetch('http://localhost/redirect.asp', {redirect: 'manual'});
  assert.equal(redirect.status, 302);
  assert.equal(new URL(redirect.headers.get('location'), 'http://localhost/').pathname, '/host.asp');
  const read = async path => {
    const res = await mf.dispatchFetch('http://localhost/' + path);
    assert.equal(res.status, 200);
    return (await res.text()).trim();
  };
  assert.equal(await read('cache.asp'), 'first');
  assert.equal(await read('rewrite.asp'), 'saved');
  assert.equal(await read('cache.asp'), 'second');
  assert.equal(await read('dispatch.asp'), '/www/photo.jpg');
  assert.equal(await read('dispatch.asp?branch=extra'), '/www/photo.jpg');
  assert.equal(await read('lock.asp'), 'locked');
  assert.equal(await read('locks.asp'), '0');
  await ado.test(mf);

  await mf.dispose();
  mf = createLocalForum({persist, bundle: fixture});
  assert.equal(await visit(mf, '3/1', session), session);
  assert.equal(await read('cache.asp'), 'second');
  const logout = await mf.dispatchFetch('http://localhost/logout.asp', {headers: {cookie: session}});
  assert.equal(logout.status, 200);
  assert.notEqual(await visit(mf, '1/2', session), session);
  console.log('ASP host, ADO, include invalidation and session recovery checks passed.');

  // Exercise the real bundle as an unauthenticated visitor. A guessed backup
  // name must require authorization before revealing whether the file exists.
  await mf.dispose();
  mf = createLocalForum({persist: join(persist, 'site')});
  for (const [path, expected] of [
    ['https://forum.example/', 403],
    ['/data/backup/leadbbs_20260301112233.sql', 403],
    ['/images/upload/guest.asp', 404],
    ['/.build/private.bin', 404],
    ['/test/fixtures/seed.sql', 404],
    ['/images/NULL.gif', 200],
  ]) {
    const response = await mf.dispatchFetch(new URL(path, 'http://localhost/').href, {redirect: 'manual'});
    assert.equal(response.status, expected, path);
    await response.arrayBuffer();
  }
  console.log('Local-only access, backup authorization and asset routing checks passed.');
} finally {
  await mf?.dispose();
  rmSync(persist, {recursive: true, force: true});
}
