// Read-only checks for the existing public demo. Never submit credentials or forms.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {checkBoard} from './board-test.mjs';
import {testThemes} from './theme-test.mjs';

const origin = 'https://leadbbs.net';
const tag = process.env.DEMO_TAG;
assert.match(tag,/^\d+-\d+$/);
const browser = await chromium.launch({executablePath:process.env.LEADBBS_CHROMIUM});
try {
  const ctx = await browser.newContext({baseURL:origin,serviceWorkers:'block'});
  await ctx.route('**/*',route => {
    const req = route.request();
    const url = new URL(req.url());
    // Native pub_command loads the read-only picker via AJAX POST. There
    // is no style ID or confirmation field. The click only sets a local cookie.
    const listStyles = req.method() === 'POST' && url.pathname === '/User/BoardStyle.asp' &&
      ['?b=0&dir=/','?b=100&dir=/'].includes(url.search) && req.postData() === 'AjaxFlag=1';
    if (url.origin !== origin || (req.method() !== 'GET' && !listStyles)) return route.abort();
    return route.continue();
  });
  const page = await ctx.newPage();
  async function open(path) {
    for (let attempt=0; attempt<6; attempt++) {
      const res = await page.goto(path,{waitUntil:'domcontentloaded'});
      if (res?.status() === 200 && res.headers()['x-forum-version'] === tag) return;
      await sleep(2500);
    }
    throw new Error('Could not reach the requested release at '+path);
  }
  await open('/');
  assert.ok(await page.locator('.head_top a[href*="login.asp" i]').count());
  await open('/Boards.asp');
  await page.waitForLoadState('load');
  await testThemes(page);
  console.log('::notice::Verified all eight theme previews, standard and extended styles, navigation and reset on leadbbs.net.');
  await open('/User/Login.asp');
  const username = page.locator('#login_form input[name=user]');
  assert.equal(await username.inputValue(),'');
  assert.ok(await username.isEditable());
  await open('/User/register.asp');
  assert.ok(await page.locator('input[value="我同意"]').isVisible());
  for (const path of ['/install/default.asp','/owner/setup','/manage/default.asp',
                      '/test/browser/helpers/q.asp','/inc/BBSSetup.asp']) {
    const res = await ctx.request.get(path,{maxRedirects:0});
    assert.equal(res.status(),404,path);
  }
  await open('/b/b.asp?B=100');
  await page.waitForLoadState('load');
  await checkBoard(page,'非官方网站','wool');
  for (const path of ['/a/a.asp?B=100&ID=2260955','/mini/Default.asp?Action=a&b=100&id=2260955']) {
    await open(path);
    const body = await page.locator('body').innerText();
    assert.ok(body.includes('非官方网站') && body.includes('wool'),path);
  }
  const link = page.locator('#thread_subject');
  const target = new URL(await link.getAttribute('href'), page.url());
  assert.equal(target.origin, origin);
  assert.equal(target.searchParams.get('id'), '2260955');
  await link.click();
  await page.waitForURL(target.href);
  await page.locator('#post_2260955:visible').first().waitFor();
  assert.ok((await page.locator('#post_2260955:visible').first().innerText()).includes('wool'));
  console.log('::notice::Original post, Mini title navigation, title and author at three widths, login, registration and guest isolation verified on leadbbs.net.');
} finally {
  await browser.close();
}
