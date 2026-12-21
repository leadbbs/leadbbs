// Worker-only limits, in addition to the supervisor's fresh sign-in and
// same-origin checks. Normal ASP management pages still check permissions.
const deny = message => new Response(message, {status:403, headers:{
  'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'private, no-store'
}});

// Positive grammar for the built-in SQL tool. Allow one table, a simple
// condition and ordering, without arbitrary expressions or subqueries.
// The ASP page always applies a result limit, even if the user omits LIMIT.
const select = new RegExp(
  '^SELECT\\s+(\\*|COUNT\\(\\*\\)|\\w+(?:\\s*,\\s*\\w+){0,15})' +
  '\\s+FROM\\s+((?:leadbbs|article|plug)_\\w+|hbtrigger_englishnews)' +
  "(?:\\s+WHERE\\s+(\\w+)\\s*(?:=|<>|>=?|<=?)\\s*(?:\\d+|'[\\w -]*'))?" +
  '(?:\\s+ORDER\\s+BY\\s+(\\w+)(?:\\s+(?:ASC|DESC))?)?' +
  '(?:\\s+LIMIT\\s+\\d{1,3}(?:\\s+OFFSET\\s+\\d{1,8})?)?$','i'
);
function forumQuery(sql) {
  if (!sql || sql.length > 1024) return false;
  const match = select.exec(sql.trim());
  if (!match || /^leadbbs_log$/i.test(match[2])) return false;
  if (!/^leadbbs_(user|applogin|setup|onlineuser)$/i.test(match[2])) return true;
  const fields = [...match[1].split(','), match[3], match[4]].filter(Boolean);
  return fields.every(field => /^(?:count\(\*\)|id|userid|username|rid|classnum|applytime|points|announcenum|lastdoingtime)$/i.test(field.trim()));
}

// Only static text and formatting in editable ASP includes. Leave styling to
// the CSS editors. No event handlers, script elements or server directives.
const formatting = /<\/?(?:p|br|b|i|u|strong|em|span|div|ul|ol|li|h[1-6]|font|blockquote|pre|code|hr)(?:\s+(?:id|class|color)=(?:"[\w #\-]+"|'[\w #\-]+'|[\w#-]+))*\s*\/?>/gi;
const safeMarkup = value => !value.replace(/<!--[a-z0-9 _.-]*-->/gi,'').replace(formatting,'').includes('<');
const limits = new Map([
  ['form_def_filemaxbytes', 2097152], ['form_def_facemaxbytes', 1024000],
  ['form_def_uploadoncenum', 3], ['form_def_uploadonedaymaxnum', 10]
]);
const editedFiles = /^(?:-1|-3|[0-3])$/;
const code = /<%|%>|<!--\s*#|<\/?script\b|javascript\s*:|\x00/i;

export async function checkMaintenance(request) {
  const url = new URL(request.url);
  const path = url.pathname.toLowerCase();
  if (!path.startsWith('/manage/')) return null;
  if (path.includes('%') || path.includes('//') || path === '/manage/update.asp') {
    return deny('请通过 Worker 部署更新程序。');
  }
  const sql = path === '/manage/database/executestring.asp';
  const file = path === '/manage/sitemanage/siteeditfilecontent.asp';
  const settings = /^\/manage\/(?:sitemanage\/(?:site|upload|ubbcode|ubbicon)setup|user\/usersetup)\.asp$/.test(path);
  const template = path === '/manage/sitemanage/templetmanage.asp';
  const site = path === '/manage/sitemanage/siteinfo.asp';
  if (site) {
    const actions = [...url.searchParams].filter(([key]) => key.toLowerCase() === 'action');
    if (actions.length > 1 || (actions.length && !/^(?:side|admanage|sitemap|upload)$/i.test(actions[0][1]))) {
      return deny('此扩展服务在 Worker 上不可用。');
    }
    if (actions[0]?.[1].toLowerCase() === 'upload') {
      for (const [key, val] of url.searchParams) {
        if (/^p_filepath$/i.test(key) && !/^(?:article\/)?images\/(?:[a-z0-9_-]+\/)*$/i.test(val)) return deny('图片目录错误。');
        if (/^p_filename$/i.test(key) && !/^[a-z0-9_]+\.(?:png|gif|jpg)$/i.test(val)) return deny('图片名错误。');
      }
      return null; // Multipart requests are also checked by uploads.js.
    }
  }
  if (request.method !== 'POST') {
    if (file && !/^\?file=(?:-1|-3|[0-3])$/i.test(url.search)) return deny('请选择协议、联系方式或样式表。');
    return null;
  }
  if (!sql && !file && !settings && !template && !site) return null;
  if ((sql || file) && url.search) return deny('请使用原始管理表单。');
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type') || '')) {
    return deny('请使用原始管理表单。');
  }
  const form = new Map();
  for (const [name, value] of new URLSearchParams(await request.clone().text())) {
    const key = name.toLowerCase();
    if (form.has(key)) return deny('表单参数重复。');
    form.set(key,value);
  }
  if (sql) {
    return forumQuery(form.get('gbl_exestring')) ? null : deny('仅支持单表 SELECT 查询。请使用论坛管理页面修改数据。');
  }
  if (file) {
    const id = form.get('file');
    const value = form.get('filecontent');
    if (!editedFiles.test(id) || value === undefined || code.test(value) || (+id < 0 && !safeMarkup(value))) {
      return deny('仅允许编辑协议、联系方式的静态格式和论坛样式表。');
    }
  }
  if (path === '/manage/sitemanage/uploadsetup.asp') {
    for (const [key, max] of limits) {
      const value = form.get(key);
      if (!/^\d+$/.test(value) || +value < 1 || +value > max) return deny('上传限制超出 Worker 允许的范围。');
    }
    if (!/^:(?:\.(?:jpg|gif|jpeg|jpe|png|pdf|txt):)+$/.test(form.get('form_def_uploadfiletype'))) {
      return deny('上传类型仅支持 JPEG、GIF、PNG、PDF 和 TXT。');
    }
  }
  for (const [key, value] of form) {
    if (code.test(value)) return deny('不能写入脚本或服务器指令。');
    if ((template || (site && /^savedata\d+$/.test(key))) && !safeMarkup(value)) return deny('请使用静态格式。');
    if (settings && key.startsWith('form_') && !['form_def_ubbicong','form_def_ubblinkdata','form_filtratebadwordstring'].includes(key)
        && /[\r\n]/.test(value)) return deny('设置值不能跨行。');
    if (/^form_def_(?:pointsname\d+|filtrateusernamestring|seller_email)$/.test(key) && value.includes('"')) return deny('设置值不能包含引号。');
    if (/^form_def_(?:updateinterval|usertestnumber)$/.test(key) && !/^\d+$/.test(value)) return deny('请输入数字。');
  }
  return null;
}
