// Exercise the packaged installer only on a disposable local Durable Object.
import assert from 'node:assert/strict';
import {testMaintenance} from './maintenance-test.mjs';
import {testThemes, testThemeSwitch, testThemeForm, testClearCookies} from './theme-test.mjs';
import {randomUUID} from 'node:crypto';

const wizard = '/install/default.asp';
const login = '/User/Login.asp';
const admin = '/manage/default.asp';
const other = 'https://other.invalid';

async function withPage(browser, base, run) {
  const {protocol, hostname, port, origin} = new URL(base);
  assert.ok(protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(hostname) && port,
    'Installer tests require a loopback Miniflare origin with an explicit port');
  const context = await browser.newContext({baseURL: origin, serviceWorkers: 'block'});
  try {
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    const page = await context.newPage();
    await run(page);
  } finally {
    await context.close();
  }
}

async function visit(page, path) {
  const response = await page.goto(path);
  assert.equal(response?.status(), 200, 'Unable to load ' + path);
}

async function click(page, target) {
  const [response] = await Promise.all([page.waitForNavigation(), page.locator(target).click()]);
  assert.equal(response?.status(), 200, 'Navigation failed after clicking ' + target);
}

async function fill(page, selector, value) {
  // Playwright includes the input value in a failed fill's call log.
  await page.locator(selector).fill(value).catch(() => { throw new Error('Cannot fill ' + selector); });
}

async function rejectPost(page, path, form, expected, origin = new URL(page.url()).origin) {
  const result = await page.request.post(path, {form, headers: {Origin: origin}, maxRedirects: 0});
  assert.ok(expected.includes(result.status()), 'Unexpected POST status ' + result.status() + ' at ' + path);
}

async function locked(page, origin) {
  const response = await page.request.get(wizard, {maxRedirects: 0});
  assert.equal(response.status(), 404, 'Installer still accessible after installation');
  await rejectPost(page, wizard, {code: randomUUID()}, [404], origin);
  await rejectPost(page, wizard + '?step=4', {submitflag: 'true2'}, [404], origin);
}

export async function testInstall(browser, base, code) {
  assert.ok(typeof code === 'string' && code.length, 'Missing temporary install code');
  const username = 'Admin_' + randomUUID().slice(0, 8);
  const password = randomUUID();
  const form = {submitflag: 'true2', adminuser: username, adminpassword: password, adminpassword2: password};
  await withPage(browser, base, async page => {
    await visit(page, '/');
    assert.equal(new URL(page.url()).pathname, wizard);
    await rejectPost(page, wizard, {code}, [403], other);
    await rejectPost(page, wizard, {code: randomUUID()}, [401, 403]);
    await rejectPost(page, wizard + '?step=4', form, [401, 403, 404]);
    await fill(page, 'input[name=code]', code);
    await click(page, 'form button');
    assert.match(await page.locator('.install_title').innerText(), /LeadBBS.*安装向导/);
    assert.equal(await page.locator('.install_step a').count(), 5);

    await click(page, 'a.install_submit');
    assert.match(await page.locator('.contents').innerText(), /读取权限检测.*√/);
    assert.match(await page.locator('.contents').innerText(), /写权限检测.*√/);
    await click(page, 'a.install_submit');
    assert.match(await page.locator('#selectdatabase').innerText(), /SQLite/);
    assert.equal(await page.locator('input[name=mysql_pwd],input[name=constr]').count(), 0);
    await click(page, '#LeadBBSFm button.install_submit');

    const final = wizard + '?step=4';
    await rejectPost(page, final, form, [403], other);
    for (const invalid of [
      {adminuser: 'x'.repeat(21)}, {adminuser: 'two,names'},
      {adminpassword2: randomUUID()}, {adminpassword: 'short', adminpassword2: 'short'}
    ]) {
      await rejectPost(page, final, {...form, ...invalid}, [400]);
    }
    for (const name of ['adminuser', 'adminpassword', 'adminpassword2']) {
      await fill(page, '#LeadBBSFm input[name=' + name + ']', form[name]);
    }
    await click(page, '#LeadBBSFm button.install_submit');
    assert.match(await page.locator('.contents').innerText(), /完成安装\./);
    assert.equal(await page.locator('a.install_submit').getAttribute('href'), login);
    await locked(page, new URL(base).origin);
    await rejectPost(page, wizard, {code}, [404]);
    await rejectPost(page, final, form, [404]);
  });
  const account = {username, password};
  await withPage(browser, base, async page => {
    await visit(page, '/Boards.asp');
    // A prior visit could leave an older domain-scoped preference behind.
    // It must not shadow new choices or reappear when the user clears them.
    await page.evaluate(() => { document.cookie = 'leadbbsstyle=border=3; Path=/; Domain='+location.hostname; });
    await page.reload();
    await testThemes(page);
    await testThemeForm(page);
    await testClearCookies(page, 'guest');
    console.log('Guest theme picker, previews, board navigation, fallback form and cookie checks passed.');
  });
  await checkInstalled(browser, base, account);
  return account;
}

// Run again against the same stored database with a new runtime and no cookies.
export async function checkInstalled(browser, base, {username, password}) {
  await withPage(browser, base, async page => {
    await locked(page, new URL(base).origin);
    const guest = await page.request.get(admin, {maxRedirects: 0});
    assert.ok([401, 403, 404].includes(guest.status()) ||
      ([302, 303].includes(guest.status()) &&
       new URL(guest.headers().location, base).pathname.toLowerCase() === login.toLowerCase()),
      'Guest could access the management dashboard');
    await visit(page, login);
    const user = page.locator('#login_form input[name=user]');
    assert.equal(await user.inputValue(), '');
    assert.ok(await user.isEditable(), 'The login screen must accept a username');
    await rejectPost(page, login, {user: username, pass: password}, [403], other);
    await user.fill(username);
    await fill(page, '#login_form input[name=pass]', password);
    await click(page, '#login_form [type=submit]');
    assert.equal(new URL(page.url()).pathname.toLowerCase(), '/boards.asp');
    await testThemeSwitch(page);
    const manage = page.locator('a.head_manage');
    assert.ok(await manage.isVisible(), 'The administrator needs a visible way into management');
    assert.equal(new URL(await manage.getAttribute('href'),page.url()).pathname.toLowerCase(),admin);
    await click(page, 'a.head_manage');
    assert.equal(await page.locator('iframe#mainFrame').count(), 0);
    await rejectPost(page, admin, {password}, [403], other);
    await rejectPost(page, '/owner/verify', {password:randomUUID()}, [401]);
    await rejectPost(page, '/manage/Database/BackupDatabase.asp', {}, [403]);
    await fill(page, 'input[name=password]', password);
    await click(page, 'button[type=submit]');
    assert.equal(await page.locator('iframe#mainFrame').count(), 1, 'Missing management dashboard');
    assert.ok((await page.locator('.top_userinfo').innerText()).includes(username));
    await testMaintenance(page);
    await testClearCookies(page, 'owner');
  });
}
