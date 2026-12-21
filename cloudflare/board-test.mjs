import assert from 'node:assert/strict';

// Called on the disposable guest reader, which accepts LeadBBS alerts.
export async function checkCopyAddress(page) {
  const ctx = page.context();
  const origin = new URL(page.url()).origin;
  const copy = page.getByText('复制本帖地址', {exact:true});
  await page.bringToFront();
  try {
    await ctx.grantPermissions(['clipboard-read','clipboard-write'], {origin});
    const [dialog] = await Promise.all([page.waitForEvent('dialog', {timeout:5000}), copy.click()]);
    assert.equal(dialog.type(), 'alert');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), page.url());

    // Chromium can still grant a user-initiated write with no pre-granted
    // permissions. Force a rejected write to exercise the manual fallback.
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('Clipboard unavailable'));
    });
    await copy.click();
    const manual = page.locator('#win_clipboard textarea');
    await manual.waitFor({timeout:5000});
    assert.equal(await manual.evaluate(t => t.value.slice(t.selectionStart,t.selectionEnd)), page.url());
  } finally {
    await page.evaluate(() => { delete navigator.clipboard.writeText; });
    await ctx.clearPermissions();
  }
}

export async function checkBoard(page, title, author) {
  const row = page.locator('#table_options tr').filter({has:page.locator('a.topictitle',{hasText:title})}).first();
  const link = row.locator('.b_list_topicname a.topictitle').first();
  const byline = row.locator('td.author .postuser').first();
  const original = page.viewportSize();
  for (const width of [1280,800,390]) {
    await page.setViewportSize({width,height:840});
    assert.ok(await link.isVisible(),'Missing topic title at width ' + width);
    assert.ok(await byline.isVisible(),'Missing byline at width ' + width);
    assert.equal((await byline.textContent()).trim(),author);
    const position = await link.boundingBox();
    const user = await byline.boundingBox();
    assert.ok(position.x < user.x && user.x < width,'Title and author must each fit at ' + width);
  }
  await page.setViewportSize(original);
}
