import assert from 'node:assert/strict';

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
