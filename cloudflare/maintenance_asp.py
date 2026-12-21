"""Worker-only changes to the original administration pages.

maintenance.js validates the incoming forms before the Worker enters ASP.
The Linux deployment continues to use the repository's unmodified pages.
"""
import re


def _once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f'Unexpected maintenance source for {old!r}')
    return source.replace(old, new)


def _pin(source, name):
    # Keep Worker-owned values out of the generated config's POST inputs.
    source = _once(source, f'Form_DEF_{name} = Trim(Request.Form("Form_DEF_{name}"))',
                   f'Form_DEF_{name} = DEF_{name}')
    if name != 'UsedDataBase':
        source = _once(source, f'name="Form_DEF_{name}"',
                       f'readonly title="Worker 部署时设定" name="Form_DEF_{name}"')
    return source


# The original executor shows affected-row counts for writes. Here we show
# the results of the read-only, single-table queries admitted by the Worker.
QUERY = '''Function LoginAccuessFul
    Dim Rs, N
    If Request.Form("submitflag") = "Dieos9xsl29LO_8" Then
        GBL_EXEString = Request.Form("GBL_EXEString")
        Set Rs = LDExeCute("SELECT * FROM (" & GBL_EXEString & ") LIMIT 25",0)
        If Rs.Eof Then
            Response.Write "<div class=frameline>没有符合条件的记录。</div>"
        Else
            Response.Write "<table class=frame_table><tr>"
            For N = 0 To Rs.Fields.Count - 1
                Response.Write "<th>" & Server.HtmlEncode(Rs.Fields(N).Name) & "</th>"
            Next
            Response.Write "</tr>"
            Do While Not Rs.Eof
                Response.Write "<tr>"
                For N = 0 To Rs.Fields.Count - 1
                    Response.Write "<td class=tdbox>"
                    If Not IsNull(Rs(N)) Then Response.Write Server.HtmlEncode(Left(Rs(N) & "",512))
                    Response.Write "</td>"
                Next
                Response.Write "</tr>"
                Rs.MoveNext
            Loop
            Response.Write "</table>"
        End If
        Rs.Close
    End If
    DisplayStringForm()
End Function

'''


def maintenance_page(path, data):
    # ID 1 and its username belong to the Worker login. Prevent ordinary
    # account administration or periodic expiry from orphaning that login.
    if path == 'manage/user/usermodify.asp':
        return _once(data.decode(), 'If Form_ID=0 Then', '''If Form_ID=1 Then
    GBL_CHK_TempStr = "超级管理员使用独立凭据。请通过<a href=""/owner/password"">修改管理员密码</a>更新密码。"
End If
If Form_ID=0 Then''').encode()
    if path == 'manage/user/inc/user_fun.asp':
        return _once(data.decode(), 'Form_ID = cCur(Form_ID)', '''Form_ID = cCur(Form_ID)
    If Form_ID = 1 Or CheckLimitNameOnly(Form_UserName) = 1 Then
        GBL_CHK_TempStr = "不能修改或使用超级管理员账号。"
        GBL_CHK_Flag = 0
        Exit Function
    End If''').encode()
    if path == 'manage/blockupdate/deleteblankuser.asp':
        return _once(data.decode(), 'OnlineTime<100 and id>', 'OnlineTime<100 and id<>1 and id>').encode()
    if path in ('manage/user/deleteforbidipanduser.asp', 'user/boardmaster/user/deleteforbidipanduser.asp',
                'user/boardmaster/user/limitusermanage.asp'):
        return _once(data.decode(), 'Case 6:\n\t\t\t\t\tIf GetBinarybit(GBL_UserName_UserLimit,1) = 1 Then',
                     'Case 6:\n\t\t\t\t\tIf GBL_UserName_UserID <> 1 And GetBinarybit(GBL_UserName_UserLimit,1) = 1 Then').encode()
    if path == 'manage/database/executestring.asp':
        source = data.decode()
        source = source[:source.index('Function LoginAccuessFul')] + QUERY + source[source.index('Function DisplayStringForm'):]
        source = source[:source.index('Function PrintTrueText')] + '%>'
        source = _once(source, '待执行SQL语句(警告：执行语句要万分小心!)',
                       'SQLite 只读单表查询，最多 25 行，每项显示前 512 字。示例：'
                       '<code>SELECT BoardID, BoardName FROM leadbbs_boards</code>')
        return source.encode()
    if path == 'manage/default.asp':
        source = data.decode().replace('file=-３', 'file=-3')
        source = re.sub(r'(?m)^.*href=<%=NewUrl%>(?:update\.asp|SiteManage/SiteInfo\.asp\?action=MoreSV).*\n', '', source)
        source = _once(source, '直接执行SQL语句', 'SQL 只读查询')
        source = _once(source, '<%If DEF_UsedDataBase = 1 Then%>\n\t\t<div class="item"><a href=<%=NewUrl%>Database/BackupDatabase.asp',
                       '<div class="item"><a href=<%=NewUrl%>Database/TableInfo.asp target="mainFrame">查看表结构</a></div>\n'
                       '\t\t<%If IsSQLite() Then%>\n\t\t<div class="item"><a href=<%=NewUrl%>Database/BackupDatabase.asp')
        return source.replace('数据库备份及压缩', '数据库备份').encode()
    if path == 'manage/sitemanage/sitesetup.asp':
        source = data.decode()
        for name in ('ManageDir', 'UsedDataBase', 'AccessDatabase', 'MasterCookies',
                     'SupervisorUserName', 'FSOString', 'RegisterFile'):
            source = _pin(source, name)
        start = source.index('<td class=tdbox>数 据 库</td>')
        end = source.index('</table></td>', start) + len('</table></td>')
        source = source[:start] + '<td class=tdbox>数据库</td><td class=tdbox>SQLite · Cloudflare Durable Object</td>' + source[end:]
        source = _once(source, '(Access数据库的存放路径，相对于根目录，前面不用加/号)', '(连接由 Worker 提供)')
        source = _once(source, '(请注意大小写，设置后请重新登录，多管理员逗号分隔)', '(安装时创建的超级管理员)')
        return source.encode()
    if path == 'manage/sitemanage/uploadsetup.asp':
        source = _pin(data.decode(), 'BBS_UploadPhotoUrl')
        source = _once(source, '不能设置大于100，设置为0表示无限制', '最多 10 个')
        return _once(source, '自定义允许上传文件的最大值，单位字节', '最多 2097152 字节，每次最多 3 个').encode()
    if path == 'manage/sitemanage/siteeditfilecontent.asp':
        source = _once(data.decode(), 'File < -4', 'File < -3')
        source = _once(source, 'File = Request("File")',
                       'File = Request.QueryString("File")\n\tIf Request.Form("SubmitFlag") <> "" Then File = Request.Form("File")')
        return source.encode()
    return data
