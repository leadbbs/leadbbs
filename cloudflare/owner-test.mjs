// Destructive smoke test for a fresh, local Miniflare object. No remote mode.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {topic, title as originalTitle} from './demo-topic.js';

const cookieName = '__Host-LeadBBS';
const admin = '/manage/default.asp';
const board = '/b/b.asp?B=100';
const wrongOrigin = 'https://other.invalid';

export async function testOwner(base, code) {
  const url = new URL(base);
  assert.ok(['http:', 'https:'].includes(url.protocol) &&
    ['127.0.0.1', '[::1]'].includes(url.hostname) && url.port &&
    url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash,
    'Owner tests require a loopback Miniflare origin with an explicit port');
  assert.ok(typeof code === 'string' && code.length, 'Missing temporary setup code');
  const origin = url.origin;
  const password = randomUUID();
  const replacement = randomUUID();
  const browser = await chromium.launch({executablePath: process.env.LEADBBS_CHROMIUM || undefined});
  try {
    async function fresh() {
      const context = await browser.newContext({baseURL: origin, serviceWorkers: 'block'});
      await context.route('**/*', route => new URL(route.request().url()).origin === origin
        ? route.continue() : route.abort());
      const page = await context.newPage();
      page.on('dialog', dialog => dialog.accept());
      return page;
    }

    async function visit(page, path) {
      const response = await page.goto(path, {waitUntil: 'load'});
      assert.equal(response?.status(), 200, 'Unable to load ' + path);
      assert.equal(new URL(page.url()).origin, origin);
    }

    async function denied(page, path, options = {}, statuses = [404]) {
      const response = await page.request.fetch(path, {...options, maxRedirects: 0});
      assert.ok(statuses.includes(response.status()), path + ' returned ' + response.status());
    }

    async function checkGuest(page) {
      await denied(page, admin);
      await denied(page, '/a/a2.asp?B=100');
      await visit(page, '/');
      assert.equal(await page.locator('a[href$="manage/default.asp" i], form[method=post i]').count(), 0);
    }

    async function submit(page, view, fields) {
      const path = '/owner/' + view;
      await visit(page, path);
      const form = page.locator('form[action="' + path + '"]');
      if (view === 'login' || view === 'setup') {
        assert.equal(await form.locator('#username').inputValue(), 'wool');
      }
      for (const [id, value] of Object.entries(fields)) {
        // Playwright logs the input value when a fill fails.
        await form.locator('#' + id).fill(value).catch(() => { throw new Error('Missing ' + view + ' field ' + id); });
      }
      const [response] = await Promise.all([
        page.waitForNavigation({waitUntil: 'domcontentloaded'}),
        form.locator('button[type=submit]').click()
      ]);
      assert.equal(response?.status(), 200, view + ' failed');
      assert.equal(new URL(page.url()).pathname, '/', view + ' did not return to the forum');
    }

    async function session(page) {
      const cookies = await page.context().cookies();
      assert.ok(!cookies.some(c => c.name === 'ASPSESSIONID'), 'Legacy session leaked to client');
      const cookie = cookies.find(c => c.name === cookieName);
      assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Strict' &&
        cookie.path === '/' && cookie.value, 'Missing secure owner session');
      return cookie.value;
    }

    async function revoked(token) {
      // Send the captured value explicitly, even if the browser cleared its cookie.
      await denied(guest, admin, {headers: {Cookie: cookieName + '=' + token}});
    }

    const guest = await fresh();
    const home = await guest.request.get('/', {maxRedirects: 0});
    assert.equal(home.headers()['x-demo-version'], 'local', 'Refusing to modify a non-test site');
    await checkGuest(guest);
    const spoof = {'X-Forum-Owner': '0'.repeat(32), 'X-Forum-Client-IP': '127.0.0.1'};
    await denied(guest, admin, {headers: spoof});
    await denied(guest, '/a/a2.asp?B=100', {headers: spoof});
    await denied(guest, '/User/register.asp');
    await denied(guest, '/User/register.asp', {method: 'POST', headers: {Origin: origin}});
    await denied(guest, '/owner/setup', {method: 'POST', headers: {Origin: wrongOrigin}}, [403, 404]);

    const owner = await fresh();
    await submit(owner, 'setup', {code, password, confirm: password});
    const first = await session(owner);
    await denied(guest, '/owner/setup');
    await denied(guest, '/owner/setup', {method: 'POST', headers: {Origin: origin},
      form: {username: 'wool', code, password, confirm: password}});
    await checkGuest(guest);
    for (const path of ['/owner/logout', '/owner/password', '/a/a2.asp']) {
      await denied(guest, path, {method: 'POST', headers: {
        Cookie: cookieName + '=' + first, Origin: wrongOrigin
      }}, [403, 404]);
    }
    await submit(owner, 'logout', {});
    assert.ok(!(await owner.context().cookies()).some(c => c.name === cookieName));
    await revoked(first);
    await submit(owner, 'login', {password});
    const second = await session(owner);
    assert.ok(second !== first, 'Login reused a revoked session');
    await submit(owner, 'password', {current: password, password: replacement, confirm: replacement});
    const rotated = await session(owner);
    assert.ok(rotated !== second, 'Password change did not rotate the session');
    await revoked(second);
    await denied(guest, '/owner/login', {method: 'POST', headers: {Origin: origin},
      form: {username: 'wool', password}}, [401]);

    const active = await fresh();
    await submit(active, 'login', {password: replacement});
    assert.ok(await session(active) !== rotated);
    await revoked(rotated);
    await checkGuest(owner);
    const links = await active.locator('a[href]').evaluateAll(as => as.map(a => new URL(a.href).pathname.toLowerCase()));
    assert.ok(links.includes(admin), 'Missing management link');
    await visit(active, admin);
    assert.equal(await active.locator('iframe#mainFrame').count(), 1, 'Missing native management shell');
    assert.equal(await active.locator('input[name=MPass]').count(), 0, 'Unexpected second login');
    await denied(active, '/User/register.asp');
    await denied(active, '/a/EditAnnounce.asp?B=100&ID=2260955&submitflag=1');
    await denied(active, '/a/a2.asp?B=100&submitflag=1');
    await visit(active, '/manage/forumboard/forumboardmanage.asp');
    assert.ok((await active.locator('body').innerText()).includes('综合讨论'));
    await denied(active, '/test/browser/helpers/q.asp');
    console.log('Owner setup, session rotation, access controls and native management shell passed.');

    const marker = randomUUID().slice(0, 8);
    const title = 'Topic ' + marker;
    const content = 'Owner body ' + marker;
    const reply = 'Owner reply ' + marker;
    async function post(id, text) {
      await visit(active, '/a/a2.asp?B=100' + (id ? '&ID=' + id : ''));
      const form = active.locator('#LeadBBSFm');
      await form.locator('input[name=Form_Title]').fill((id ? 'Re ' : '') + title);
      await active.waitForFunction(() => typeof edt_doc !== 'undefined' && !!edt_doc?.body);
      await active.evaluate(value => {
        edt_doc.body.textContent = value;
        if (typeof edt_checkContent === 'function') edt_checkContent();
      }, text);
      const [response] = await Promise.all([
        active.waitForNavigation({waitUntil: 'domcontentloaded'}),
        form.locator('input[name=submit2]').click({force: true})
      ]);
      assert.equal(response?.status(), 200, 'Post submission failed');
    }

    await post(null, content);
    await visit(active, board);
    const link = active.locator('a.topictitle').filter({hasText: title}).first();
    assert.ok(await link.count(), 'New topic absent from the board');
    const path = new URL(await link.getAttribute('href'), active.url());
    const id = [...path.searchParams].find(([key]) => key.toLowerCase() === 'id')?.[1];
    assert.ok(/^\d+$/.test(id) && id !== '2260955', 'Invalid new topic identifier');
    // Respect LeadBBS's built-in post interval.
    await active.waitForTimeout(11000);
    await post(id, reply);

    const reader = await fresh();
    await checkGuest(reader);
    await visit(reader, board);
    assert.equal(await reader.locator('a.topictitle').filter({hasText: title}).count(), 1);
    await visit(reader, '/a/a.asp?B=100&ID=' + id);
    const bodies = await reader.locator('[id^=Content]').allInnerTexts();
    assert.ok(bodies.some(t => t.includes(content)), 'Guest cannot read topic body');
    assert.ok(bodies.some(t => t.includes(reply)), 'Guest cannot read threaded reply');
    const authors = await reader.locator('.a_author').allInnerTexts();
    assert.deepEqual(authors.map(s => s.trim()), ['wool', 'wool']);
    await visit(active, '/a/a.asp?B=100&ID=' + id);
    const edit = active.locator('a.owner-edit');
    assert.equal(await edit.count(),1, 'Missing reply edit link');
    assert.equal(await reader.locator('a.owner-edit').count(),0, 'Guest saw an edit link');
    await active.waitForTimeout(3000);
    await visit(active, await edit.getAttribute('href'));
    await active.waitForFunction(() => typeof edt_doc !== 'undefined' && !!edt_doc?.body);
    await active.evaluate(value => {
      edt_doc.body.textContent = value;
      if (typeof edt_checkContent === 'function') edt_checkContent();
    }, reply + ' updated');
    await Promise.all([
      active.waitForNavigation({waitUntil:'domcontentloaded'}),
      active.locator('#LeadBBSFm input[name=submit2]').click()
    ]);
    await visit(reader, '/a/a.asp?B=100&ID=' + id);
    assert.ok((await reader.locator('.a_content').allInnerTexts()).some(t => t.includes(reply + ' updated')),
      'Edited reply was not visible to guest');
    await visit(reader, topic);
    assert.equal(await reader.locator('.a_anctitle').innerText(), originalTitle);
    assert.ok((await reader.locator('#Content2260955').innerText()).includes('https://www.leadbbs.com/'));
    console.log('Owner posting, threaded reply and independent guest reading passed.');
  } finally {
    await browser.close();
  }
}
