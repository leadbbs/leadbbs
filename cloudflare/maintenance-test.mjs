// Run in the installer suite after the supervisor's management confirmation.
import assert from 'node:assert/strict';
import {checkMaintenance} from './maintenance.js';

const sql = '/manage/Database/ExecuteString.asp';
const file = '/manage/SiteManage/SiteEditFileContent.asp';
const query = GBL_EXEString => ({submitflag:'Dieos9xsl29LO_8', GBL_EXEString});
const edit = (File, fileContent) => ({SubmitFlag:'yes', File, fileContent});
const boards = query('SELECT BoardID, BoardName FROM leadbbs_boards ORDER BY BoardID LIMIT 2');

export async function testMaintenance(page) {
  const base = new URL(page.url());
  assert.ok(base.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(base.hostname) && base.port);
  const post = (path, form) => page.request.post(path, {form, headers:{Origin:base.origin}, maxRedirects:0});
  const rows = await post(sql, boards);
  assert.equal(rows.status(), 200);
  assert.match(await rows.text(), /Default Forum/);
  assert.equal((await post(sql, query('SELECT COUNT(*) FROM lead_fs'))).status(), 403);
  assert.equal((await post(file, edit(-4, ''))).status(), 403);
  assert.equal((await post(file, edit(-1, '<script></script>'))).status(), 403);
  const contacts = await post(file, edit(-3, '<p>Local Test</p>'));
  assert.equal(contacts.status(), 200);
  assert.match(await contacts.text(), /成功更新文件内容/);
  assert.equal((await post(file, edit(-3, ''))).status(), 200);
}

// Standalone checks of the Worker request policy without a running instance.
if (import.meta.main) {
  async function check(path, form, allowed) {
    const options = form ? {method:'POST',body:new URLSearchParams(form)} : {};
    const request = new Request('https://forum.invalid' + path, options);
    const error = await checkMaintenance(request);
    assert.equal(error?.status || 200, allowed ? 200 : 403, path);
    assert.equal(request.bodyUsed, false);
  }
  await check(sql, boards, true);
  await check(sql, query('SELECT COUNT(*) FROM leadbbs_user'), true);
  await check(sql, query('SELECT id,username FROM leadbbs_user WHERE id=1'), true);
  await check(sql, query('SELECT * FROM owner_auth'), false);
  await check(sql, query('SELECT * FROM leadbbs_user'), false);
  await check(sql, query('UPDATE leadbbs_boards SET TopicNum=0'), false);
  await check(sql, {...boards,gbl_exestring:'SELECT * FROM lead_fs'}, false);
  await check(file, edit(-1, '<p id="abc">Hello<br><font color=blue>论坛</font></p>'), true);
  await check(file, edit(-3, 'Contact us'), true);
  await check(file, edit(1, 'p { color: blue }'), true);
  await check(file, edit(-4, 'test'), false);
  await check(file, edit(-1, '<% %>'), false);
  await check('/manage/Update.asp', null, false);
  await check('/manage/SiteManage/SiteInfo.asp?action=Side', null, true);
  await check('/manage/SiteManage/SiteInfo.asp?action=MoreSV', null, false);
  console.log('Worker maintenance policy checks passed.');
}
