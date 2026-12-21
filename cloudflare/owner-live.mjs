// No credentials or writes. Check the real hostname without ever activating
// the account or submitting a form to the public deployment.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {setTimeout as sleep} from 'node:timers/promises';
import {miniTopic} from './demo-topic.js';

const origin = 'https://leadbbs.net';
const tag = process.env.DEMO_TAG;
async function check() {
  assert.match(tag, /^\d+-\d+$/);
  const browser = await chromium.launch({executablePath:process.env.LEADBBS_CHROMIUM});
  try {
    const context = await browser.newContext({baseURL:origin,serviceWorkers:'block'});
    for (let attempt=0; ; attempt++) {
      const res = await context.request.get('/demo.css?v=3',{maxRedirects:0});
      if (res.ok() && res.headers()['x-demo-version'] === tag) break;
      if (attempt >= 20) throw new Error('Domain did not reach requested version');
      await sleep(3000);
    }
    const page = await context.newPage();
    await context.route('**/*', route => {
      const req = route.request();
      if (req.method() !== 'GET' || new URL(req.url()).origin !== origin) return route.abort();
      return route.continue();
    });
    const open = async path => {
      const res = await page.goto(path);
      assert.equal(res.status(),200,path);
      assert.equal(res.headers()['x-demo-version'],tag);
      assert.equal(new URL(page.url()).origin,origin);
    };
    await open('/');
    assert.ok(await page.locator('a[href="/owner/login"]').isVisible());
    assert.equal(await page.locator('.owner-actions').count(),0);
    await open(miniTopic);
    assert.ok(await page.locator('#Content2260955').isVisible());
    assert.equal((await page.locator('.a_author').innerText()).trim(),'wool');
    await open('/owner/login');
    assert.equal(await page.locator('#username').inputValue(),'wool');
    assert.equal(await page.locator('#password').getAttribute('type'),'password');
    for (const path of ['/a/a2.asp?B=100','/manage/default.asp','/User/register.asp','/test/browser/helpers/q.asp']) {
      const res = await context.request.get(path,{maxRedirects:0});
      assert.equal(res.status(),404,path);
    }
    const setup = await context.request.get('/owner/setup',{maxRedirects:0});
    if (setup.status() === 200) {
      await page.setViewportSize({width:390,height:844});
      await open('/owner/setup');
      assert.equal(await page.locator('#username').inputValue(),'wool');
      for (const id of ['code','password','confirm']) {
        assert.ok(await page.locator('#' + id).isVisible());
      }
      console.log('::notice::One-time wool activation is available on leadbbs.net. No form was submitted.');
    } else {
      assert.equal(setup.status(),404);
      console.log('::notice::Activation is closed on leadbbs.net.');
    }
    console.log('::notice::Live domain, original post, login and guest restrictions verified.');
  } finally {
    await browser.close();
  }
}
check().catch(error=>{
  console.log('::error::Domain check ' + error.message.replace(/[\r\n%]/g,' ').slice(0,230));
  process.exitCode=1;
});
