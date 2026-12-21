// Exercise the public demo in an empty browser context, like a first-time guest.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

export async function browse(base, {fresh = false} = {}) {
  const url = new URL(base);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  assert.ok(url.protocol === 'https:' || (local && url.protocol === 'http:'),
    'Use HTTPS or a local HTTP server');
  assert.ok(!url.username && !url.password && !url.search && !url.hash && url.pathname === '/',
    'Provide the demo origin without credentials, paths or query parameters');

  const browser = await chromium.launch({executablePath: process.env.LEADBBS_CHROMIUM || undefined});
  try {
    const context = await browser.newContext({serviceWorkers: 'block'});
    for (const [path, method] of [['/manage/default.asp','GET'], ['/test/browser/helpers/q.asp','GET'],
                                  ['/a/a.asp?B=100&ID=1','POST'], ['/User/Login.asp','GET']]) {
      const result = await context.request.fetch(new URL(path, url).href, {method, maxRedirects: 0});
      assert.equal(result.status(), 404, 'Disabled route should be inaccessible');
    }
    const page = await context.newPage();
    const failures = new Set();
    context.on('page', () => failures.add('unexpected second tab'));
    context.on('requestfailed', req => failures.add('failed ' + req.resourceType()));
    context.on('response', res => {
      if (res.status() >= 400) failures.add(res.request().resourceType() + ' HTTP ' + res.status());
    });
    await context.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin !== url.origin) failures.add('external request');
      else if (!['GET', 'HEAD'].includes(request.method())) failures.add('non-read request');
      else return route.continue();
      return route.abort();
    });

    async function checkPage(name) {
      await page.waitForLoadState('load');
      const text = await page.locator('body').innerText();
      assert.ok(text.trim(), name + ' is empty');
      const timing = page.locator('.pagebottom .createtime');
      assert.ok(await timing.isVisible(), name + ' has no visible processing time');
      assert.match(await timing.innerText(), /Page created in [0-9]+[.,][0-9]{4} seconds with [1-9][0-9]* queries\./);
      assert.match(await timing.innerText(), /Worker round trip: \d+ ms/);
      const posts = await page.locator('form[method="post" i], [formmethod="post" i]').count();
      assert.equal(posts, 0, name + ' exposes a posting form');
      assert.equal(failures.size, 0, name + ' failed checks: ' + [...failures].join(', '));
      return text.replace(/\s+/g, ' ');
    }

    async function follow(path, name) {
      // Match relative links as well as site-root links. Check the resulting
      // URL on this page, so target=_blank cannot pass by opening a new tab.
      const link = page.locator(`a[href$="${path.slice(1)}" i]:visible`).first();
      assert.ok(await link.count(), 'Missing link to ' + name);
      await Promise.all([
        page.waitForURL(next => next.origin === url.origin &&
          (next.pathname + next.search).toLowerCase() === path.toLowerCase()),
        link.click()
      ]);
      return checkPage(name);
    }

    const home = await page.goto(url.href);
    if (fresh) {
      assert.equal(home.headers()['x-demo-version'], 'local');
      assert.equal(home.headers()['x-asp-program'], 'precompiled');
    }
    await checkPage('Board list');
    const board = await follow('/b/b.asp?B=100', 'sample board');
    assert.ok(board.includes('Welcome to LeadBBS'), 'Missing discussion title on board');
    const topic = await follow('/a/a.asp?B=100&ID=1', 'sample topic');
    assert.ok(topic.includes('This is a sample discussion.'), 'Missing discussion text on topic');
    assert.equal((await context.cookies()).filter(c => c.name === 'ASPSESSIONID').length, 0);
    console.log('Public guest navigation passed in Chromium.');
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('Usage: node demo-browser.mjs <https-url>');
  await browse(process.argv[2]);
}
