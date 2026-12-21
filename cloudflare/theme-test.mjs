import assert from 'node:assert/strict';

async function checkPreviews(page, names) {
  // Each <img> has a transparent spacer as its src. Decode the actual CSS
  // background so that missing files and HTML error pages both fail.
  const previews = await page.locator('#stylelist .skinlist img').evaluateAll(images =>
    Promise.all(images.map(async element => {
      const image = new Image();
      const url = /^url\("([^"]+)"\)$/.exec(getComputedStyle(element).backgroundImage);
      if (!url) throw new Error('Missing theme preview');
      image.src = url[1];
      await image.decode().catch(() => { throw new Error('Broken theme preview ' + image.src); });
      return [new URL(image.src).pathname, image.naturalWidth, image.naturalHeight];
    })));
  assert.deepEqual(previews, names.map(name => ['/images/style/preview/' + name + '.jpg',140,105]));
}

async function choose(page, id, previews) {
  await page.locator('a[onclick*="选择风格"]:visible').first().click();
  if (id >= 1000) await page.locator('#stylelist a[href*="action=extended"]').click();
  const option = page.locator(`#stylelist a[href*="&s=${id}&"]`);
  await option.waitFor();
  if (previews) await checkPreviews(page, previews);
  const [response] = await Promise.all([page.waitForNavigation(), option.click()]);
  assert.equal(response?.status(), 200, 'Reload after picking style ' + id);
  const preference = await page.evaluate(() => document.cookie.split('; ').find(c => c.startsWith('__Host-ForumStyle=')));
  assert.equal(preference, '__Host-ForumStyle=border=' + id);
}

async function checkStyle(page, path) {
  const sheet = await page.locator('link[title=cssfile]').evaluate(link => new URL(link.sheet.href).pathname);
  assert.equal(sheet, '/inc/' + path);
  if (path === 'style1.css') {
    const navbar = await page.locator('.head_top_out').evaluate(bar => getComputedStyle(bar).backgroundColor);
    assert.equal(navbar, 'rgb(139, 198, 62)', 'Style 1 should turn the navigation bar green');
  } else if (path === 'css/01003.css') {
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundImage);
    assert.ok(background.includes('/images/style/extend/01003/'), 'Missing bubu background');
  }
}

async function clearPreference(page) {
  await page.context().clearCookies({name:'__Host-ForumStyle'});
  assert.equal((await page.reload()).status(), 200);
  await checkStyle(page, 'css/01002.css');
}

export async function testThemeSwitch(page) {
  await choose(page, 1);
  await checkStyle(page, 'style1.css');
  await clearPreference(page);
}

// The public smoke test uses testThemes and never posts a logout form.
// Exercise the footer only on a disposable installation.
export async function testClearCookies(page, role) {
  const url = new URL(page.url());
  assert.ok(url.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(url.hostname) && url.port);
  await page.goto('/Boards.asp');
  const logout = page.locator('a.head_logout');
  assert.equal(await logout.count(), role === 'guest' ? 0 : 1);
  await choose(page, 1);
  await checkStyle(page, 'style1.css');
  await page.evaluate(() => { document.cookie = 'unrelated=keep; Path=/'; });
  const previous = await page.context().cookies();
  const session = previous.find(c => c.name === (role === 'owner' ? '__Host-LeadBBS' : '__Host-Forum'));
  assert.ok(session?.httpOnly && session.secure);
  const [response] = await Promise.all([page.waitForNavigation(),
    page.getByRole('button',{name:'清空COOKIE',exact:true}).click()]);
  assert.equal(response?.status(), 200);
  assert.equal(new URL(page.url()).pathname, '/Boards.asp');
  await checkStyle(page, 'css/01002.css');
  const now = await page.context().cookies();
  assert.ok(now.some(c => c.name === 'unrelated' && c.value === 'keep'));
  assert.ok(!now.some(c => ['__Host-ForumStyle','__Host-LeadBBS'].includes(c.name)));
  assert.ok(!now.some(c => c.name === session.name && c.value === session.value));
  await page.reload();
  assert.equal(await logout.count(), 0);
  await checkStyle(page, 'css/01002.css');
  // A browser with the old member or administrator cookie must also be signed out.
  if (role !== 'guest') {
    const old = await page.request.get('/Boards.asp', {headers:{Cookie:session.name+'='+session.value}});
    assert.equal(old.status(), 200);
    assert.ok(!(await old.text()).includes('class="head_logout"'), 'The old session is still valid');
  }
}

// Only run the original confirmation form against the local installation.
export async function testThemeForm(page) {
  await page.goto('/User/BoardStyle.asp?b=0&s=2');
  await Promise.all([page.waitForNavigation(), page.locator('form:has(input[name=SureFlag]) [type=submit]').click()]);
  await page.goto('/Boards.asp');
  await checkStyle(page, 'style2.css');
  const cookies = (await page.context().cookies()).filter(c => c.name === '__Host-ForumStyle');
  assert.equal(cookies.length, 1);
  const [cookie] = cookies;
  assert.equal(cookie.value, 'border=2');
  assert.ok(cookie.secure && !cookie.httpOnly && cookie.sameSite === 'Lax' && cookie.path === '/');
  await clearPreference(page);

  for (const value of ['border=1&border=3', 'border=99999']) {
    await page.evaluate(v => {
      document.cookie = '__Host-ForumStyle='+v+'; Path=/; Secure';
    },value);
    assert.equal((await page.context().cookies()).find(c => c.name === '__Host-ForumStyle')?.value, value);
    await page.reload();
    await checkStyle(page, 'css/01002.css');
  }
  await page.context().clearCookies({name:'__Host-ForumStyle'});
}

export async function testThemes(page) {
  await checkStyle(page, 'css/01002.css');
  await choose(page, 1, ['style0','style1','style2','style3']);
  await checkStyle(page, 'style1.css');
  assert.equal((await page.goto('/b/b.asp?B=100')).status(), 200);
  await checkStyle(page, 'style1.css');
  await choose(page, 1003, ['01000','01001','01002','01003']);
  await checkStyle(page, 'css/01003.css');
  assert.equal((await page.goto('/Boards.asp')).status(), 200);
  await checkStyle(page, 'css/01003.css');
  await choose(page, 0);
  await checkStyle(page, 'style0.css');
  await clearPreference(page);
}
