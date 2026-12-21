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
