// Keep the original LeadBBS attachment UI, permissions and VFS persistence.
// Only canonical multipart data may reach the legacy binary upload parser.
const totalLimit = 2 * 1024 * 1024;
const formLimit = 512 * 1024;
export const MAX_MULTIPART = totalLimit + formLimit;
const formPaths = new Set([
  '/a/a2.asp', '/a/editannounce.asp', '/article/center.asp',
  '/user/usermodify.asp', '/manage/sitemanage/siteinfo.asp'
]);
const mime = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['jpe', 'image/jpeg'],
  ['png', 'image/png'], ['gif', 'image/gif'], ['pdf', 'application/pdf'], ['txt', 'text/plain']
]);
const error = (status, reason) => new Response('上传失败。' + reason, {
  status, headers: {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'}
});
const badForm = () => error(400, '表单无效。');
const tooLarge = () => error(413, '每次最多上传三个附件，合计不超过 2048K。');
const badFile = () => error(415, '请上传有效的 PNG、JPEG、GIF、PDF 或 UTF-8 TXT 文件。');

function validContent(bytes, type, avatar) {
  const size = bytes.length;
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const starts = (...magic) => magic.every((v, i) => bytes[i] === v);
  // Limit dimensions before the avatar service or a reader decodes the image.
  const valid = (w,h) => w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= (avatar ? 1000000 : 16000000);
  switch (type) {
    case 'image/png':
      return size >= 45 && starts(137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82) &&
        view.getUint32(size - 8) === 0x49454e44 && valid(view.getUint32(16), view.getUint32(20));
    case 'image/gif':
      return size >= 14 && starts(71,73,70,56) && [55,57].includes(bytes[4]) &&
        bytes[5] === 97 && bytes[size - 1] === 59 && valid(view.getUint16(6,true), view.getUint16(8,true));
    case 'image/jpeg':
      if (!starts(255,216,255) || view.getUint16(size - 2) !== 0xffd9) return false;
      // Read the size from the first frame header, skipping metadata.
      for (let i = 2; i + 8 < size && bytes[i] === 255; ) {
        const marker = bytes[i + 1];
        if (marker === 255) { i++; continue; }
        const length = view.getUint16(i + 2);
        if (length < 2 || i + 2 + length > size || marker === 0xda) return false;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return length >= 11 && valid(view.getUint16(i + 7), view.getUint16(i + 5));
        }
        i += 2 + length;
      }
      return false;
    case 'application/pdf':
      return starts(37,80,68,70,45) &&
        new TextDecoder().decode(bytes.subarray(-1024)).trimEnd().endsWith('%%EOF');
    case 'text/plain':
      try {
        return !bytes.includes(0) && new TextDecoder('utf-8', {fatal:true}).decode(bytes).trim().length > 0;
      } catch { return false; }
    default:
      return false;
  }
}

function reserve(sql, memberId, count) {
  const now = Date.now();
  sql.exec('CREATE TABLE IF NOT EXISTS upload_rate (member INTEGER PRIMARY KEY, expires INTEGER, n INTEGER)');
  sql.exec('DELETE FROM upload_rate WHERE expires <= ?', now);
  return sql.exec(`INSERT INTO upload_rate VALUES (?, ?, ?)
    ON CONFLICT(member) DO UPDATE SET n = n + excluded.n WHERE n + excluded.n <= 10 RETURNING n`,
    memberId, now + 86400000, count).toArray().length === 1;
}

export async function checkUpload(request, memberId, sql) {
  if (request.method !== 'POST') return request;
  const url = new URL(request.url);
  const path = url.pathname.toLowerCase();
  const flags = [...url.searchParams].filter(([key]) => key.toLowerCase() === 'dontrequestformflag');
  const multipart = /^multipart\/form-data\s*;/i.test(request.headers.get('Content-Type') || '');
  if (!multipart && !flags.length) return request;
  if (!Number.isSafeInteger(memberId) || memberId < 1) return error(403, '请先登录。');
  if (!formPaths.has(path) || !multipart || flags.length !== 1 || flags[0][1] !== '1') return badForm();
  if (Number(request.headers.get('Content-Length')) > MAX_MULTIPART) return tooLarge();

  let form;
  try { form = await request.formData(); } catch { return badForm(); }
  const avatar = path === '/user/usermodify.asp';
  const board = path === '/manage/sitemanage/siteinfo.asp';
  const fields = avatar ? /^userface$/i : board ? /^p_upfile$/i : /^file(?:edit)?\d{1,14}$/i;
  const limit = avatar ? 1024000 : board ? 524288 : totalLimit;
  // Do not forward caller-controlled MIME headers, field names or boundaries.
  // The old ASP parser and the Workers parser do not accept exactly the same
  // multipart syntax. Serialize only fields and files checked here.
  const body = new FormData();
  let parts = 0, count = 0, size = 0, textBytes = 0;
  const encoder = new TextEncoder();
  for (const [key, value] of form) {
    if (++parts > 256 || !/^[a-z0-9_-]{1,80}$/i.test(key)) return badForm();
    if (typeof value === 'string') {
      textBytes += encoder.encode(value).length;
      if (textBytes > formLimit) return tooLarge();
      if (avatar && /^upload_[xy][12]$/i.test(key) && value && !/^\d{1,4}$/.test(value)) return badForm();
      if (avatar && /^upload_filename$/i.test(key) && value) {
        const staged = /^(?:\.\.\/)?temp\/uface_(\d+)\.(?:jpe?g|jpe|gif|png)$/i.exec(value);
        if (!staged || Number(staged[1]) !== memberId) return badForm();
      }
      if (board && /^p_filepath$/i.test(key) && value &&
          !/^\/?(?:article\/)?images\/(?:[\w-]+\/)*$/i.test(value)) return badForm();
      if (board && /^p_filename$/i.test(key) && value &&
          !/^[a-z0-9_]+\.(?:gif|jpg|png)$/i.test(value)) return badForm();
      body.append(key, value);
      continue;
    }
    // Browsers send an empty placeholder for each unselected file input.
    if (!value.name && !value.size) continue;
    if (!fields.test(key) || !value.size) return badForm();
    size += value.size;
    if (avatar && size > limit) return error(413, '头像大小不能超过 1000K。');
    if (board && size > limit) return error(413, '版面图片大小不能超过 512K。');
    if (++count > (board || avatar ? 1 : 3) || size > limit) return tooLarge();
    const ext = value.name.match(/\.([a-z]{3,4})$/i)?.[1].toLowerCase();
    const type = mime.get(ext);
    if (!type || ((avatar || board) && !type.startsWith('image/')) ||
        (value.type && value.type !== type && value.type !== 'application/octet-stream') ||
        !validContent(new Uint8Array(await value.arrayBuffer()), type, avatar)) return badFile();
    if (board) {
      const target = Number(form.get('p_boardid')) > 0 ? 'png' : String(form.get('p_filename')).split('.').pop();
      if (type !== mime.get(target.toLowerCase())) return badFile();
    }
    // The original filename also appears in UBB strings and HTTP headers.
    const base = value.name.slice(0, -ext.length - 1).replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 20);
    body.append(key, value.slice(0, value.size, type), (base || 'file') + '.' + ext);
  }
  if (count && !reserve(sql, memberId, count)) return error(429, '每个账号每天最多上传十个文件。');
  const headers = new Headers(request.headers);
  headers.delete('Content-Type');
  headers.delete('Content-Length');
  return new Request(request.url, {method:'POST', headers, body});
}

// The native file script has already checked the board and download token.
// Inline only raster images. Even a PDF or text file must be downloaded.
export function secureDownload(url, response) {
  if (url.pathname.toLowerCase() !== '/a/file.asp' || response.status !== 200) return response;
  const headers = new Headers(response.headers);
  const type = headers.get('Content-Type')?.split(';')[0].toLowerCase();
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (['image/gif', 'image/jpeg', 'image/png'].includes(type)) {
    headers.set('Content-Type',type);
    headers.set('Content-Disposition','inline');
  } else if (type === 'application/octet-stream') {
    headers.set('Content-Type','application/octet-stream');
    const disposition = headers.get('Content-Disposition') || '';
    if (!/^attachment; filename\*=UTF-8''[\w.%_-]+$/i.test(disposition)) headers.set('Content-Disposition','attachment');
  } else return new Response(null,{status:404});
  return new Response(response.body, {status:response.status, headers});
}
