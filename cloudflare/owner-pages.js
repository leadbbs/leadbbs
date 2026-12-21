// These screens work without any client JavaScript or asset requests.
const username = `
  <label for="username">管理员账号</label>
  <input id="username" name="username" autocomplete="username" value="wool" readonly>`;

// An HTML pattern counts Unicode code points. maxlength would count UTF-16 units.
const newPassword = `
  <label for="password">新密码</label>
  <input id="password" name="password" type="password" autocomplete="new-password"
    required pattern=".{14,128}" aria-describedby="length" title="请使用 14 至 128 个字符">
  <small id="length">请使用 14 至 128 个字符，建议使用密码管理器生成并保存。</small>
  <label for="confirm">确认新密码</label>
  <input id="confirm" name="confirm" type="password" autocomplete="new-password"
    required pattern=".{14,128}" title="请再次输入新密码">`;

const pages = {
  setup: {
    title: '启用管理员账号',
    fields: username + `
      <label for="code">一次性启用码</label>
      <input id="code" name="code" type="password" autocomplete="one-time-code"
        required aria-describedby="code-help">
      <small id="code-help">仅首次启用时需要。请勿将启用码分享给他人。</small>` + newPassword,
    button: '启用账号',
    link: '<a href="/owner/login">已有账号，去登录</a>'
  },
  login: {
    title: '管理员登录',
    fields: username + `
      <label for="password">密码</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required>`,
    button: '登录',
    link: '<a href="/owner/setup">首次使用，启用管理员账号</a>'
  },
  password: {
    title: '修改密码',
    fields: `
      <label for="current">当前密码</label>
      <input id="current" name="current" type="password" autocomplete="current-password" required>` + newPassword,
    button: '保存新密码',
    link: '<a href="/">取消</a>'
  },
  logout: {
    title: '退出登录',
    fields: '<p>确定要退出当前管理员账号吗？退出后仍可浏览公开版面。</p>',
    button: '确认退出',
    link: '<a href="/">取消</a>'
  }
};

function escapeText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function ownerPage(view, error = '') {
  if (typeof view !== 'string' || !Object.hasOwn(pages, view)) throw new TypeError('Unknown owner page');
  const {title, fields, button, link} = pages[view];
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'">
<title>${title} · LeadBBS 论坛</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:linear-gradient(#e1f1ff,#f7fbff 400px) no-repeat #f7fbff;
  color:#173d5f;font:15px/1.6 Arial,"PingFang SC","Microsoft YaHei",sans-serif}
a{color:#0765a5;text-decoration:none}
a:hover{text-decoration:underline}
header{background:linear-gradient(#155783,#10436b);border-bottom:3px solid #6abce7}
nav{max-width:970px;margin:auto;padding:12px 20px;display:flex;align-items:center;justify-content:space-between}
nav a{color:white;font-size:14px}
.brand{font-size:20px;font-weight:bold;letter-spacing:-.5px}
.brand span{margin-left:8px;font-size:15px;letter-spacing:2px}
main{width:min(430px,calc(100% - 28px));margin:clamp(24px,7vh,72px) auto;
  border:1px solid #a6cce9;border-radius:8px;overflow:hidden;background:white;box-shadow:0 8px 22px #134c8010}
h1{margin:0;padding:15px 7%;font-size:21px;color:#144671;background:#edf7ff;border-bottom:1px solid #c5dff2}
form{padding:22px 7%}
label{display:block;font-weight:bold}
input+label,small+label{margin-top:16px}
input,button{display:block;width:100%;padding:10px 12px;border-radius:4px;font:inherit;font-size:16px;line-height:1.5}
input{margin-top:5px;border:1px solid #94b7d2;color:#173d5f}
input[readonly]{background:#f2f7fb;color:#476780}
small{display:block;margin-top:6px;color:#476780;font-size:13px}
button{margin:24px 0 12px;background:#0769ad;color:white;border:1px solid #04598f;cursor:pointer;font-weight:bold}
button:hover{background:#005789}
:focus-visible{outline:3px solid #48a8e8;outline-offset:2px}
p{margin:0}
[role=alert]{padding:10px 12px;margin-bottom:18px;color:#922825;background:#fff4f1;
  border-left:3px solid #b73530;overflow-wrap:anywhere}
footer{text-align:center;font-size:14px}
footer a{display:inline-block;padding:5px 10px}
</style>
</head>
<body>
<header><nav><a class="brand" href="/">LeadBBS<span>论坛</span></a><a href="/">返回论坛首页</a></nav></header>
<main>
  <h1>${title}</h1>
  <form method="post" action="/owner/${view}" accept-charset="UTF-8">
    ${error ? '<p role="alert">' + escapeText(error) + '</p>' : ''}
    ${fields}
    <button type="submit">${button}</button>
    <footer>${link}</footer>
  </form>
</main>
</body>
</html>`;
}
