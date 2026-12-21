"""Adapt the original installer in the Worker bundle only.

The Durable Object supplies the converted installer schema before the final
request. ASP still checks the host, tests the connection, creates the supervisor,
writes BBSSetup.asp, saves RID 1051 and locks the installation.
"""
import re
import secrets


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f"Unexpected LeadBBS installer source for {old!r}")
    return source.replace(old, new)


def replace_block(source, start, end, replacement):
    left = source.index(start)
    return source[:left] + replacement + source[source.index(end, left):]


# The DB binding belongs to the Worker. No connection string makes the round
# trip through the browser. Confirm ADODB can actually query the bound object.
SQLITE_STEP = '''sub install_step3form
    Dim probe
    If Request.Form("submitflag") = "true" Then
        OpenDatabase("sqlite:worker")
        If GBL_CHK_TempStr = "" Then
            Set probe = Con.Execute("SELECT 1 AS ready")
            If probe.EOF Then GBL_CHK_TempStr = "SQLite"
            probe.Close
        End If
        CloseDatabase()
        If GBL_CHK_TempStr = "" Then
            install_step4form()
            Exit Sub
        End If
    End If
%>
    <div class="contenttitle" id="databasecontenttitle">配置数据库</div>
    <%If GBL_CHK_TempStr <> "" Then%>
        <div class="line redfont">连接数据库失败，请检查 Worker 的 Durable Object 绑定。</div>
    <%End If%>
    <form action="default.asp?step=3" method="post" id="LeadBBSFm">
        <input name="submitflag" value="true" type="hidden" />
        <div id="selectdatabase" class="line">
            <span class="name">数据库类型：</span>SQLite（Cloudflare Durable Object）
        </div>
        <div class="line">数据库已绑定到此 Worker，无需填写服务器地址或密码。</div>
        <button type="submit" class="install_submit">提交设置</button>
    </form>
<%
End Sub


'''


def wizard(source):
    source = replace_once(source, "若要再次安装请重新上传原始文件。", "完成后安装入口将自动关闭。")
    source = replace_once(source, "论坛安装已锁定，若要重新安装请上传替换inc/BBSSetup.asp文件.", "论坛安装已锁定。")
    # AxonASP can construct compatibility objects for Windows extensions
    # even when this build cannot provide their services.
    source = replace_once(source, '<li><%call CheckObjInstalled("leadbbs.bbsCode",1)%></li>\n'
                          '<li><%call CheckObjInstalled("JMail.SMTPMail",1)%></li>',
                          '<li>此部署未启用 leadbbs.bbsCode 和 JMail.SMTPMail。</li>')
    source = replace_block(source, "sub install_step3form", "Sub install_step4form", SQLITE_STEP)
    # Keep the original validation and form. Only the Worker receives the
    # chosen password. ASP receives two copies of a random legacy credential.
    source = replace_block(source, '\tadminuser = left(', '\tif request.form("submitflag")', '''
    adminuser = Request.Form("adminuser")
    adminpassword = Request.Form("adminpassword")
    adminpassword2 = Request.Form("adminpassword2")
''')
    source = replace_block(source, '\t$id = function(id)', '\t</script>', '''
    document.getElementById("step4").className = "on"
''')
    source = replace_once(source, ' onsubmit="submitonce(this);return ValidationPassed;"', '')
    source = replace_block(source, '\t<input name="constr"', '\t<div class="line">', '')
    source = replace_once(source, 'maxlength=30 type="text" name=adminuser',
                          r'required maxlength="20" pattern="[A-Za-z_][A-Za-z0-9_\-]{0,19}" '
                          'autocomplete="username" type="text" name=adminuser')
    source = replace_once(source, "此用户名将成为论坛超级管理员并注册",
                          "以字母或下划线开头，可含数字、连字符，最多 20 位")
    for field in ("adminpassword", "adminpassword2"):
        source = replace_once(source,
            f'maxlength=20 type="password" name={field} size="25" value="<%=htmlEncode({field})%>"',
            f'required pattern=".{{14,128}}" autocomplete="new-password" type="password" name={field} size="25"')
    source = replace_once(source, "超级管理员密码", "超级管理员密码，14 至 128 个字符")
    source = replace_once(source, '<a href="javascript:;" onclick="submitonce(this);" class="install_submit">提交设置</a>',
                          '<button type="submit" class="install_submit">提交设置</button>')
    # A failed schema/user/config write must not print the success marker.
    source = replace_block(source, 'function exesql(sql,flag)', 'sub install_step5form', '''
Function exesql(sql,flag)
    If flag = 0 Or flag = 3 Then
        Set exesql = Con.Execute(sql)
    Else
        Con.Execute(sql)
    End If
End Function

''')
    source = replace_block(source, '\tif dtype = "1" then', '\tOpenDatabase(constr)', '''
    dtype = 2
    setupstr = "sqlite:worker"
    constr = setupstr
''')
    source = replace_block(source, '\tprintline("<b>请耐心等候完成安装', '\tdim sql,rs', '''
    Dim filestr
    printline("SQLite 数据库初始化完成。")
''')
    source = replace_once(source, '\tCALL Update_InsertSetupRID(1051,"inc/BBSSetup.asp",0,filestr,',
                          '\tIf GBL_CHK_TempStr <> "" Then Response.End\n'
                          '\tCALL Update_InsertSetupRID(1051,"inc/BBSSetup.asp",0,filestr,')
    return replace_once(source, 'href="<%=DEF_BBS_HomeUrl%>manage/" class="install_submit">点击进入后台管理',
                        'href="/User/Login.asp" class="install_submit">点击登录论坛')


def installer_script(path: str, data: bytes) -> bytes:
    if path == "install/default.asp":
        # Only a successful submission of the administrator form reaches step 5.
        return replace_once(data.decode(), '\t\tcase 5:\n\t\t\tinstall_step5form()\n', '').encode()
    if path == "install/scripts/install_fun.asp":
        return wizard(data.decode()).encode()
    if path == "inc/inchtm/bottom_ad.asp":
        return b""
    if path == "inc/bbssetup.asp":
        source = data.decode()
        if not all(source.count(line) == 1 for line in (
                'Response.Redirect "install/default.asp"', 'Const DEF_AccessDatabase = "data/global.asa"',
                'const DEF_UsedDataBase = 1', 'const DEF_SupervisorUserName = ",Admin,"')):
            raise ValueError("The Worker installer requires the original uninstalled BBSSetup.asp")
        for name, value in (("DEF_TopAdString", '""'), ("DEF_DownKey", f'"{secrets.token_hex(24)}"'),
                            ("DEF_RepeatLoginTimeOut", "0")):
            source, count = re.subn(rf"(?im)^(const {name} = ).*$", lambda m: m[1] + value, source)
            if count != 1:
                raise ValueError(f"Unexpected BBSSetup.asp setting {name}")
        return source.encode()
    return data
