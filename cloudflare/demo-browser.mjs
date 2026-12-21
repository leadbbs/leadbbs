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
                                  ['/a/a.asp?B=100&ID=2260955','POST'],
                                  ['/mini/Default.asp?Action=a&b=100&id=2260955','POST'],
                                  ['/mini/Default.asp?Action=a&b=100&id=2260956','GET'],
                                  ['/mini/Default.asp?Action=a&b=100&id=2260955&extra=1','GET'], ['/User/Login.asp','GET']]) {
      const result = await context.request.fetch(new URL(path, url).href, {method, maxRedirects: 0});
      assert.equal(result.status(), 404, 'Disabled route should be inaccessible');
    }
    const page = await context.newPage();
    const failures = new Set();
    const file = request => new URL(request.url()).pathname.replace(/[^./a-z0-9_-]/gi, '');
    context.on('page', () => failures.add('unexpected second tab'));
    let blockedInsights = 0;
    let failedInsights = 0;
    await page.addInitScript(() => {
      window.insightsBlocked = false;
      document.addEventListener('securitypolicyviolation', event => {
        if (event.disposition === 'enforce' && event.effectiveDirective.startsWith('script-src') &&
            event.blockedURI.startsWith('https://static.cloudflareinsights.com/beacon.min.js')) {
          window.insightsBlocked = true;
        }
      });
    });
    context.on('requestfailed', req => {
      if (req.resourceType() === 'script' && req.url().startsWith('https://static.cloudflareinsights.com/beacon.min.js')) {
        failedInsights++;
        return;
      }
      failures.add('failed ' + req.resourceType() + ' ' + file(req));
    });
    context.on('response', res => {
      if (res.status() >= 400) failures.add(file(res) + ' HTTP ' + res.status());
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
      assert.doesNotMatch(text, /Welcome to LeadBBS|This is a sample discussion|E2E113604/);
      const timing = page.locator('.pagebottom .createtime');
      assert.ok(await timing.isVisible(), name + ' has no visible processing time');
      assert.match(await timing.innerText(), /Page created in [0-9]+[.,][0-9]{4} seconds with [1-9][0-9]* queries\./);
      assert.match(await timing.innerText(), /Worker round trip: \d+ ms/);
      const posts = await page.locator('form[method="post" i], [formmethod="post" i]').count();
      assert.equal(posts, 0, name + ' exposes a posting form');
      if (await page.evaluate(() => window.insightsBlocked)) blockedInsights++;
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
    const index = await checkPage('Board list');
    assert.ok(index.includes('非官方网站') && index.includes('wool'), 'Missing latest post on index');
    const board = await follow('/b/b.asp?B=100', 'board');
    assert.ok(board.includes('非官方网站') && board.includes('wool'), 'Missing post on board');
    assert.equal(await page.locator('a.topictitle').count(), 1);
    async function checkTopic(text) {
      assert.ok(text.includes('2026-07-30 23:51:53'));
      assert.equal(await page.locator('.a_anctitle').innerText(), '非官方网站');
      const author = page.locator('.a_author');
      assert.ok(await author.isVisible());
      assert.equal((await author.innerText()).trim(), 'wool');
      const body = page.locator('#Content2260955');
      assert.equal((await body.innerText()).replace(/\s+/g, ' '),
        '官方网站：https://www.leadbbs.com/ （仅存论坛代码压缩包）、 部署到Linux：https://github.com/leadbbs/leadbbs （非官方，无维护，仅留作纪念）');
      assert.deepEqual(await body.locator('a').evaluateAll(as => as.map(a => a.href)),
        ['https://www.leadbbs.com/', 'https://github.com/leadbbs/leadbbs']);
    }
    await checkTopic(await follow('/a/a.asp?B=100&ID=2260955', 'topic'));
    await page.setViewportSize({width:390, height:844});
    await page.goto(new URL('/mini/default.asp', url).href);
    await checkPage('Mini index');
    await page.goto(new URL('/mini/Default.asp?Action=a&b=100&id=2260955', url).href);
    await checkTopic(await checkPage('Original topic link'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal((await context.cookies()).filter(c => c.name === 'ASPSESSIONID').length, 0);
    console.log('::notice::Cloudflare Insights beacon failures ' + failedInsights + ', pages with browser-confirmed CSP blocks ' + blockedInsights);
    assert.equal(failedInsights, blockedInsights, 'Unexplained failures of the optional Insights beacon');
    console.log('Public guest navigation passed in Chromium.');
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('Usage: node demo-browser.mjs <https-url>');
  try {
    await browse(process.argv[2]);
  } catch (error) {
    const line = error.stack?.match(/demo-browser\.mjs:\d+/)?.[0] || 'browser';
    const message = error.message.replace(/https?:\/\/[^ ]+/g, '[url]').replace(/[\r\n%]/g, ' ').slice(0,400);
    console.log('::error::' + line + ' ' + message);
    process.exitCode = 1;
  }
}
