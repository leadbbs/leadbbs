"""Bridge the Worker's verified owner identity to the original ASP login checks."""


def owner_bridge(data):
    # This header is created inside the Durable Object only for an authenticated
    # session. No client-supplied header or cookie reaches the ASP host.
    source = data.decode()
    marker = "GetUserNamePassword()\n\nSub GetUserNamePassword"
    if source.count(marker) != 1:
        raise ValueError("Unexpected LeadBBS authentication entry point")
    return source.replace(marker, '''GetUserNamePassword()
If Len(Request.ServerVariables("HTTP_X_FORUM_OWNER")) = 32 Then
    GBL_CHK_User = "wool"
    GBL_CHK_Pass = Request.ServerVariables("HTTP_X_FORUM_OWNER")
    GBL_CookiePassFlag = 0
    GBL_CHK_Flag = 1
    Session(DEF_MasterCookies & "Manager") = "manage"
End If

Sub GetUserNamePassword''').encode()


def owner_dashboard(data):
    """Replace unsupported Windows probes, legacy polling and upload controls."""
    source = data.decode()
    start = source.index("function refresh_info()")
    end = source.index("</script>", start)
    source = source[:start] + source[end:]
    start = source.index('<div class=frametitlehead>论坛信息一览</div>')
    end = source.index("frame_BottomInfo()", start)
    return (source[:start] + '''<div class=frametitlehead>论坛信息一览</div>
    <div class="frameline">管理员：<%=HtmlEncode(GBL_CHK_User)%>　·　注册已关闭</div>
    <div class="frameline">LeadBBS 9.2　·　AxonASP　·　Cloudflare Workers　·　SQLite</div>
    <div class="frameline"><a href="/Boards.asp" target="_top">查看论坛</a>　·　
    <a href="/a/a2.asp?B=100" target="_top">发表新主题</a>　·　
    <a href="/owner/password" target="_top">修改密码</a></div>
    <div class="frameline">选择上方的「版面分类」或「版面」管理论坛。打开帖子即可编辑或回复。</div>
    <%
    ''' + source[end:]).encode()
