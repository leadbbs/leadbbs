// 10 — the mini/mobile UI, avatar upload and skin switching: the last flows that had
// only ever been checked as "the page renders".
import { B, goTo, httpPost, rec, summary, browser, login, dbNum, dbOne, currentCaptcha, reveal } from './lib.mjs';

const br = await browser();
const p = await login(br, 'admin', 'leadbbs123');
const stamp = Date.now().toString().slice(-6);

// -------------------------------------------------------------- mini/mobile UI
{
  await p.goto(`${B}/mini/Default.asp`, { waitUntil: 'domcontentloaded' });
  // A synchronous external tracker in the stock footer stalled all Mini pages
  // before DOMContentLoaded whenever its host was slow (issue #1).
  const external = await p.locator('#bottom_ad script[src]').evaluateAll(scripts =>
    scripts.map(s => new URL(s.src)).filter(u => u.origin !== location.origin).map(u => u.host));
  const home = p.locator('.board-list a').first();
  await home.waitFor({ state: 'visible' });
  rec('mini home shows its boards without a third-party footer script',
      external.length === 0 && (await p.locator('body').innerText()).length > 40,
      external.join(', '));

  await p.goto(`${B}/mini/Default.asp?Action=b&b=100`, { waitUntil: 'domcontentloaded' });
  const list = await p.locator('a[href*="ction=a"][href*="id="]').count();
  rec('mini board page lists topics', list > 0, `${list} topic link(s)`);

  // and each of those topic links opens (this 500'd until mini got its own PrintTrueText)
  if (list > 0) {
    const href = await p.locator('a[href*="ction=a"][href*="id="]').first().getAttribute('href');
    const r = await p.goto(new URL(href, `${B}/mini/`).href, { waitUntil: 'domcontentloaded' }).catch(() => null);
    const body = r ? await p.locator('body').innerText() : '';
    rec('mini topic view opens', !!r && r.status() === 200 && body.length > 40,
        `${href} -> HTTP ${r ? r.status() : 'error'}`);
  }

  // Use a new seven-digit topic so both links, the hidden value and the row
  // written by a real reply must agree. An increased row count is insufficient.
  const title = 'Mini 中文标题 ' + stamp;
  const text = '中文正文 + 50% %u0041 ' + stamp + ' 🙂';
  const send = async () => {
    const cap = p.locator('input[name=ForumNumber]');
    if (await cap.count()) await cap.fill(await currentCaptcha(p));
    const [response] = await Promise.all([
      p.waitForResponse(r => /\/a2\.asp\?ajaxflag=1/i.test(r.url()) && r.request().method() === 'POST'),
      p.locator('#LeadBBSFm input[type=submit]').click({force:true}),
    ]);
    return (await response.text()).trim();
  };
  await goTo(p, `${B}/mini/Default.asp?Action=p&b=100`);
  await p.fill('input[name=Form_Title]', title);
  await p.fill('textarea[name=Form_Content]', text);
  const saved = await send();
  const id = await dbOne(p, `SELECT ID FROM leadbbs_announce WHERE Title='${title}' AND ParentID=0`);
  rec('Mini creates a topic with a Chinese title and returns its decimal ID',
      /^\d{7,}$/.test(id) && saved === 'success|' + id, saved.slice(0,80));
  if (/^\d+$/.test(id)) {
    const topic = `${B}/mini/Default.asp?Action=a&b=100&id=${id}`;
    const links = ['#thread_subject', '#header a.ui-btn-right', '.announcecontent a.button2'];
    await goTo(p, topic);
    const targets = await Promise.all(links.map(sel => p.locator(sel).first().getAttribute('href')));
    rec('Mini displays the original Unicode text and links retain the post ID',
        (await p.locator('.postmessage').first().innerText()).includes(text) &&
        targets.every(h => new URL(h,topic).searchParams.get('id') === id), targets.join(', '));
    for (const which of [1,2]) {
      await goTo(p, new URL(targets[which],topic).href);
      const back = await p.locator('#returnUR').getAttribute('href');
      rec(`Mini reply link ${which} opens the right form and returns to its topic`,
          await p.locator('#anc_rid').inputValue() === id &&
          (await p.locator('input[name=Form_Title]').inputValue()) === 'Re:' + title &&
          new URL(back,topic).searchParams.get('id') === id, back);
    }
    // A stale Mini tab must never turn an invalid reply into another topic.
    await p.waitForTimeout(11000);
    const before = await dbNum(p,'SELECT count(*) FROM leadbbs_announce');
    const bad = await httpPost(p, '/a/a2.asp?ajaxflag=1', new URLSearchParams({
      ID:'2.260955e+06', BoardID:'100', submitflag:'true', Form_Title:title, Form_Content:text
    }).toString());
    rec('a malformed reply ID is rejected before writing',
        bad.body.includes('编号无效') && await dbNum(p,'SELECT count(*) FROM leadbbs_announce') === before);
    const reply = '中文回复 ' + stamp;
    await p.fill('textarea[name=Form_Content]', reply);
    const sent = await send();
    const child = await dbOne(p, `SELECT ID FROM leadbbs_announce WHERE ParentID=${id} AND RootIDBak=${id} AND Content LIKE '%${reply}%'`);
    rec('Mini saves a reply under its original topic', !!child && sent === 'success|' + child, sent.slice(0,80));
    // Check the automatic AJAX return, before any manual navigation can hide a failure.
    const shown = await p.locator('.postmessage').filter({hasText:reply}).first()
      .waitFor({state:'visible',timeout:15000}).then(()=>true,()=>false);
    rec('Mini returns to the topic with the new reply visible', shown);
  }
}

// ---------------------------------------------------------------- avatar upload
{
  const me = await dbOne(p, "SELECT ID FROM leadbbs_user WHERE UserName='admin'");
  const beforeDir = await dbOne(p, `SELECT PhotoDir FROM leadbbs_userface WHERE UserID=${me} ORDER BY ID DESC LIMIT 1`);
  // the avatar control lives on its own tab, not the main profile page
  await p.goto(`${B}/User/UserModify.asp?action=uploadface`, { waitUntil: 'domcontentloaded' });
  const input = p.locator('input[type="file"][name="userface"]').first();
  const has = await input.count() > 0;
  rec('avatar upload form is available on its tab', has);
  if (has) {
    // Setting an avatar is a TWO-step flow: upload, then crop (the crop needs a source
    // at least 20px each way, so use a real 100x100 image the site already ships).
    // The submit button is name="submit", which shadows form.submit — call the
    // prototype method so the real multipart post actually goes out.
    await reveal(input);
    await input.setInputFiles(new URL('../../images/face/0001.GIF', import.meta.url).pathname);   // .GIF on purpose: §48
    await p.waitForTimeout(800);
    await p.evaluate(() => {
      document.getElementsByName('upload_step')[0].value = '1';
      HTMLFormElement.prototype.submit.call(document.getElementById('LeadBBSFm'));
    });
    // the staged name arrives via the response's upload_resetajax() callback — wait for
    // it rather than guessing a timeout (a fixed wait made this flaky under load)
    await p.waitForFunction(
      () => (document.getElementsByName('upload_filename')[0] || {}).value,
      null, { timeout: 20000 }).catch(() => {});
    const staged = await p.evaluate(() => document.getElementsByName('upload_filename')[0].value);
    rec('avatar upload stages the image', /uface_/.test(staged || ''), staged || 'nothing staged');

    await p.evaluate(() => {
      const g = n => document.getElementsByName(n)[0];
      g('upload_step').value = ''; g('upload_x1').value = '0'; g('upload_y1').value = '0';
      g('upload_x2').value = '80'; g('upload_y2').value = '80';
      g('userface').value = '';
      HTMLFormElement.prototype.submit.call(document.getElementById('LeadBBSFm'));
    });
    await p.waitForTimeout(6000);
  }
  const dir = await dbOne(p, `SELECT PhotoDir FROM leadbbs_userface WHERE UserID=${me} ORDER BY ID DESC LIMIT 1`);
  rec('cropping saves the avatar', !!dir && dir !== beforeDir, `PhotoDir=${dir || 'none'}`);

  // and it must actually render on a post, not just exist in the table
  const tid = await dbOne(p, 'SELECT ID FROM leadbbs_announce WHERE ParentID=0 AND BoardID=100 ORDER BY ID DESC LIMIT 1');
  const broken = [];
  p.on('response', r => { if (r.status() >= 400 && /face|upload/i.test(r.url())) broken.push(r.url()); });
  await p.goto(`${B}/a/a.asp?B=100&ID=${tid}`, { waitUntil: 'domcontentloaded' });
  const shown = await p.evaluate(() =>
    [...document.images].map(i => i.getAttribute('src')).filter(s => /upload\/face/i.test(s || '')));
  rec('the uploaded avatar renders on a post', shown.length > 0 && broken.length === 0,
      `${shown[0] || 'not shown'}${broken.length ? ', broken: ' + broken.length : ''}`);
}

// ------------------------------------------------------------------ skin switch
{
  const sheets = () => p.evaluate(() =>
    [...document.querySelectorAll('link[rel="stylesheet"]')].map(l => l.getAttribute('href')).join('|'));
  await p.goto(`${B}/Boards.asp`, { waitUntil: 'domcontentloaded' });
  const before = await sheets();

  // the 风格 menu entry loads the picker into a layer; picking a style sets a cookie
  // client-side (LD.Cookie.Add) and reloads — so drive the real link, not the endpoint
  const menu = p.locator('a[onclick*="选择风格"]').first();
  const haveMenu = await p.locator('a[onclick*="选择风格"]').count() > 0;
  rec('skin picker is reachable from the page menu', haveMenu);
  let clicked = false;
  if (haveMenu) {
    await reveal(menu);
    await menu.click({ force: true });
    await p.waitForTimeout(2500);
    // pick a VISIBLE one: the picker markup also carries hidden entries
    const opt = p.locator('a[onclick*="setStyle"]:visible');
    const n = await opt.count();
    if (n > 1) {
      await reveal(opt.nth(1));
      await opt.nth(1).click({ force: true });
      await p.waitForTimeout(2500);
      clicked = true;
    }
    rec('skin picker lists the available styles', n > 1, `${n} style link(s)`);
  }
  await p.goto(`${B}/Boards.asp`, { waitUntil: 'domcontentloaded' });
  const after = await sheets();
  rec('chosen skin is applied on the next page load', clicked && after !== before, `${before} -> ${after}`);
  // Use the actual footer to restore the default and end the forum session.
  await p.evaluate(() => { document.cookie = 'unrelated=keep; Path=/'; });
  const signedIn = await p.locator('a.head_logout').count();
  await Promise.all([p.waitForNavigation(), p.getByRole('button',{name:'清空COOKIE',exact:true}).click()]);
  await p.reload();
  rec('clear cookies resets the theme and signs out only this forum',
      signedIn === 1 && await p.locator('a.head_logout').count() === 0 &&
      await p.locator('.head_top a[href*="login.asp" i]').count() > 0 && (await sheets()) === before &&
      await p.evaluate(() => document.cookie.split('; ').includes('unrelated=keep')));
}

await br.close();
process.exit(summary('10-mobile-misc') ? 0 : 1);
