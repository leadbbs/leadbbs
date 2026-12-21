// Uses the newly registered, local-only member from member-test.mjs.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function testUpload(member, reader) {
  const base = new URL(member.url());
  assert.ok(base.protocol === 'http:' && base.hostname === '127.0.0.1' && base.port &&
    base.origin === new URL(reader.url()).origin, 'Uploads require a local disposable forum');

  const text = Buffer.from('测试资料\n' + randomUUID());
  const file = {name:'说明.txt', mimeType:'text/plain', buffer:text};
  const post = (page, data) => page.request.post('/a/a2.asp?dontRequestFormFlag=1', {
    maxRedirects:0, headers:{Origin:base.origin}, multipart:{file0:data}
  });
  const denied = await post(reader, file);
  assert.ok([401,403,404].includes(denied.status()), 'Anonymous upload accepted');
  for (const [data, status] of [
    [{...file, name:'example.asp'}, 415],
    [{...file, name:'example.png', mimeType:'image/png'}, 415],
    [{...file, buffer:Buffer.alloc(2 * 1024 * 1024 + 1, 97)}, 413],
  ]) {
    assert.equal((await post(member, data)).status(), status, 'Unexpected status for ' + data.name);
  }

  // LeadBBS imposes a ten-second interval after the previous image post.
  await member.waitForTimeout(11000);
  const title = 'Document ' + randomUUID().slice(0, 8);
  assert.equal((await member.goto('/a/a2.asp?B=100')).status(), 200);
  const form = member.locator('#LeadBBSFm');
  await form.locator('input[name=Form_Title]').fill(title);
  await member.waitForFunction(() => typeof edt_doc !== 'undefined' && !!edt_doc?.body);
  await member.evaluate(() => {
    edt_doc.body.textContent = 'Download the UTF-8 text attachment';
    if (typeof edt_checkContent === 'function') edt_checkContent();
  });
  await form.locator('input[name=file0]').setInputFiles(file);
  const [result] = await Promise.all([
    member.waitForNavigation({waitUntil:'domcontentloaded'}),
    form.locator('input[name=submit2]').first().click({force:true})
  ]);
  assert.equal(result?.status(), 200, 'Member attachment post failed');
  await reader.goto('/b/b.asp?B=100');
  const link = reader.locator('a.topictitle').filter({hasText:title}).first();
  const topic = new URL(await link.getAttribute('href'), reader.url());
  assert.equal(topic.origin, base.origin);
  await reader.goto(topic.href);
  const attachment = reader.locator('a[href*="file.asp?" i]').filter({hasText:file.name}).first();
  const target = new URL(await attachment.getAttribute('href'), reader.url());
  assert.equal(target.origin, base.origin);
  const download = await reader.request.get(target.href, {maxRedirects:0});
  assert.equal(download.status(), 200, 'Download was missing or redirected to a raw file');
  assert.equal(download.headers()['content-type'], 'application/octet-stream');
  assert.equal(download.headers()['x-content-type-options'], 'nosniff');
  assert.match(download.headers()['content-disposition'], /^attachment\b/i);
  assert.deepEqual(await download.body(), text);
  console.log('Guest and invalid upload denial, member text upload and protected download passed.');
}
