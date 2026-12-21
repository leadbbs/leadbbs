// Browser smoke for the disposable, installer-created site in site-local.mjs.
// Never provision a test identity on a live Worker or ship helper ASP routes.
import assert from 'node:assert/strict';
import {checkBoard, checkCopyAddress} from './board-test.mjs';
import {randomBytes} from 'node:crypto';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {testUpload} from './upload-test.mjs';
import {testThemeSwitch, testClearCookies} from './theme-test.mjs';

function localDatabase(persist) {
  const dir = join(persist, 'do');
  const files = readdirSync(dir, {recursive:true}).filter(name => /\/[a-f0-9]{64}\.sqlite$/.test(name));
  assert.equal(files.length, 1, 'Expected one disposable Miniflare SQLite object');
  return new DatabaseSync(join(dir, files[0]), {readOnly:true});
}

async function verificationCode(page, db) {
  const input = page.locator('input[name=ForumNumber]');
  const [image] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname.toLowerCase() === '/user/number.asp'),
    input.focus()
  ]);
  assert.equal(image.status(), 200);
  await image.finished();
  await page.waitForFunction(() => document.querySelector('#verifycode')?.naturalWidth > 1);
  // The test runs serially with a private data directory. Only this browser
  // requested an image. AxonASP 2.3.5 stores RndNum as a G3SES string (type
  // byte, little-endian byte count, UTF-8 bytes) in the session's first chunk.
  const row = db.prepare(`SELECT p.data FROM lead_fs_parts p JOIN lead_fs f USING(path)
    WHERE p.path GLOB '/sessions/*.g3ses' AND p.part=0 ORDER BY f.mtime DESC LIMIT 1`).get();
  const code = row && Buffer.from(row.data).toString('latin1').match(/rndnum\x01\x04\x00\x00\x00([A-Z]{4})/i);
  assert.ok(code, 'Native verification image did not persist a four-letter code');
  await input.fill(code[1]);
}

async function submit(button) {
  const [response] = await Promise.all([
    button.page().waitForNavigation({waitUntil:'load'}),
    button.click({force:true})
  ]);
  assert.equal(response?.status(), 200, 'Native form submission failed');
}

// Add a second file through the edit form, then remove just that file. The
// original image must stay available even when the user fills every free slot.
async function testAttachmentEdit(member, db, id, reader) {
  const edit = '/a/EditAnnounce.asp?b=100&ID=' + id;
  const form = member.locator('#LeadBBSFm');
  const picker = form.locator('input[name=file0]');
  const submitEdit = async () => {
    if (await form.locator('input[name=ForumNumber]').count()) await verificationCode(member, db);
    await submit(form.locator('input[name=submit2]').first());
  };
  const files = db.prepare('SELECT ID, FileName FROM leadbbs_upload WHERE AnnounceID=? ORDER BY ID');
  const original = files.get(id);
  const extra = {name:'second.txt', mimeType:'text/plain', buffer:Buffer.from('attachment edit')};
  await member.goto(edit);
  await member.waitForFunction(() => typeof edt_doc !== 'undefined' && !!edt_doc?.body);
  assert.ok(await member.evaluate(() => typeof Upl_submit === 'function' && DEF_FileMaxBytes === 2097152));
  await picker.setInputFiles(extra);
  await submitEdit();
  const [kept, added] = files.all(id);
  assert.deepEqual(kept, original);
  assert.equal(added?.FileName,extra.name);

  await member.goto(edit);
  await member.waitForFunction(() => typeof edt_doc !== 'undefined' && !!edt_doc?.body);
  // Two stored files leave just one slot on the Worker.
  const [warning] = await Promise.all([member.waitForEvent('dialog'),
    picker.setInputFiles([{...extra,name:'third.txt'},{...extra,name:'fourth.txt'}])]);
  assert.match(warning.message(),/最多可添加 1 个附件/);
  assert.equal(await picker.evaluate(el => el.files.length), 0);
  await form.locator('input[name=filedel'+added.ID+']').uncheck();
  await submitEdit();
  assert.deepEqual(files.all(id), [original]);
  await reader.reload();
  await reader.waitForFunction(() => Array.from(document.images).some(i => i.naturalWidth === 160 &&
    i.naturalHeight === 80 && /file\.asp/i.test(i.src)));
  console.log('Editing attachments preserved the original, enforced capacity and removed the selected file.');
}

export async function testMember(browser, base, persist) {
  const url = new URL(base);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port,
    'Registration test requires the local Miniflare server');
  const db = localDatabase(persist);
  const contexts = [];
  const name = 'mb' + randomBytes(4).toString('hex');
  const password = randomBytes(7).toString('hex');  // Native member registration caps passwords at 15.
  const title = 'Image ' + name;
  const message = 'Shared by ' + name;
  async function open(path) {
    const ctx = await browser.newContext({baseURL:url.origin, serviceWorkers:'block'});
    contexts.push(ctx);
    await ctx.route('**/*', route => new URL(route.request().url()).origin === url.origin
      ? route.continue() : route.abort());
    const page = await ctx.newPage();
    page.on('dialog', d => d.accept());
    assert.equal((await page.goto(path)).status(), 200, path);
    return page;
  }
  try {
    // Respect the registration interval after the installer created the supervisor.
    await new Promise(resolve => setTimeout(resolve, 11000));
    const reg = await open('/User/register.asp');
    await submit(reg.locator('input[value="我同意"]'));
    await reg.locator('input[name=Form_username]').fill(name);
    await reg.locator('input[name=Form_password1]').fill(password);
    await reg.locator('input[name=Form_password2]').fill(password);
    await reg.locator('input[name=moreinfo]').check({force:true});
    await reg.locator('select[name=sel_question]').selectOption('我的家乡是？', {force:true});
    await reg.locator('input[name=Form_Answer]').fill(randomBytes(5).toString('hex'));
    await verificationCode(reg, db);
    await submit(reg.locator('input[type=submit]').first());
    const user = db.prepare('SELECT ID FROM leadbbs_user WHERE UserName=?').get(name);
    assert.ok(user?.ID > 1, 'Registration did not create a regular member');
    await contexts.pop().close();

    // A separate context verifies the actual login form rather than relying on
    // the cookies LeadBBS may set at registration.
    const member = await open('/User/Login.asp');
    const login = member.locator('#login_form');
    await login.locator('input[name=user]').fill(name);
    await login.locator('input[name=pass]').fill(password);
    await submit(login.locator('input[type=submit]'));
    assert.equal((await member.goto('/Boards.asp')).status(), 200);
    await testThemeSwitch(member);
    const text = await member.locator('.head_top').textContent();
    assert.ok(text.includes(name) && text.includes('退出'), 'Member login failed');
    assert.equal(await member.locator('a.head_manage').count(),0);
    for (const path of ['/manage/', '/manage/default.asp', '/manage/Database/BackupDatabase.asp',
      '/data/backup/leadbbs_20260101000000.sql', '/test/browser/helpers/q.asp']) {
      const r = await member.request.get(path, {maxRedirects:0});
      assert.equal(r.status(), 404, 'Unexpected member access to ' + path);
    }
    console.log('Native member registration, login and administrator isolation passed.');

    // LeadBBS applies its posting interval to new members too.
    await member.waitForTimeout(11000);
    assert.equal((await member.goto('/a/a2.asp?B=100')).status(), 200);
    const form = member.locator('#LeadBBSFm');
    await form.locator('input[name=Form_Title]').fill(title);
    await member.waitForFunction(() => typeof edt_doc !== 'undefined' && !!edt_doc?.body);
    const png = await member.evaluate(body => {
      edt_doc.body.textContent = body;
      if (typeof edt_checkContent === 'function') edt_checkContent();
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 80;
      const context = canvas.getContext('2d');
      context.fillStyle = '#bc2424';
      context.fillRect(0, 0, 160, 80);
      return canvas.toDataURL().split(',')[1];
    }, message);
    await form.locator('input[name=file0]').setInputFiles({
      name:'example.png', mimeType:'image/png', buffer:Buffer.from(png, 'base64')
    });
    if (await form.locator('input[name=ForumNumber]').count()) await verificationCode(member, db);
    await submit(form.locator('input[name=submit2]').first());
    const topic = db.prepare('SELECT ID FROM leadbbs_announce WHERE Title=? AND UserID=?').get(title, user.ID);
    assert.ok(topic, 'Member post missing');
    assert.equal(db.prepare('SELECT count(*) n FROM leadbbs_upload WHERE AnnounceID=?').get(topic.ID).n, 1);
    const reader = await open('/a/a.asp?B=100&ID=' + topic.ID);
    await reader.waitForFunction(() => Array.from(document.images).some(i =>
      i.naturalWidth === 160 && i.naturalHeight === 80 && i.clientWidth > 0 &&
      new URL(i.src).origin === location.origin && /file\.asp/i.test(i.src)));
    const body = await reader.locator('body').innerText();
    assert.ok(body.includes(message) && !body.includes('[upload='), 'Guest did not see rendered post');
    console.log('Member posting and visible image attachment in a separate guest browser passed.');
    await checkCopyAddress(reader);
    await testAttachmentEdit(member, db, topic.ID, reader);
    await testUpload(member, reader);
    await reader.goto('/b/b.asp?B=100');
    await checkBoard(reader,title,name);
    await testClearCookies(member, 'member');
  } finally {
    db.close();
    await Promise.all(contexts.map(ctx => ctx.close()));
  }
}
