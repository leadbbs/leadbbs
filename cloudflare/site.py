"""Package the original forum and its installer from the clean Linux release tree."""
from pathlib import Path
import io
import json
import shutil
import struct
import subprocess
import tarfile

from install_schema import schema
from installer_asp import installer_script, replace_once
from maintenance_asp import maintenance_page
from upload_asp import upload_script

OUT = Path('.site')
PUBLIC = {'.gif', '.png', '.jpg', '.jpeg', '.bmp', '.ico', '.js', '.css', '.svg',
          '.swf', '.mp3', '.ttf', '.eot', '.woff', '.woff2', '.htm', '.html', '.wasm', '.xml'}
# Static assets that can also be changed by the native administration panel.
EDITABLE = ('inc/style', 'inc/css/', 'inc/templet/', 'inc/js/ad.js', 'inc/inchtm/', 'article/inc/cache/',
            'images/style/preview/')


def application(path, data):
    data = installer_script(path, data)
    data = upload_script(path, data)
    data = maintenance_page(path, data)
    if path == 'inc/js/common.js':
        # A legacy Domain cookie may coexist with a host cookie of the same
        # name and be sent first. Give the Worker its own host-only preference.
        marker = 'var expiredate = LD.Cookie.Get(DEF_MasterCookies,"expires");'
        data = replace_once(data.decode(), marker, '''if (name === DEF_MasterCookies+"style") {
            document.cookie = "__Host-ForumStyle="+value+"; Path=/; Secure; SameSite=Lax; Max-Age=2592000";
            return;
        }
        ''' + marker).encode()
    if path == 'user/inc/usertopic.asp':
        data = replace_once(data.decode(), 'name=pass tabindex=92 type=password maxlength=20',
                            'name=pass tabindex=92 type=password autocomplete="current-password"').encode()
    if path == 'inc/board_popfun.asp':
        # Only the Durable Object can provide these headers. Keep native
        # member sessions and CheckPass, but disallow legacy login as user 1.
        source = replace_once(data.decode(), 'GetUserNamePassword()\n\nSub GetUserNamePassword', '''GetUserNamePassword()
If Len(Request.ServerVariables("HTTP_X_FORUM_OWNER")) = 32 Then
    GBL_CHK_User = Request.ServerVariables("HTTP_X_FORUM_NAME")
    GBL_CHK_Pass = Request.ServerVariables("HTTP_X_FORUM_OWNER")
    GBL_CookiePassFlag = 0
    GBL_CHK_Flag = 1
    If Request.ServerVariables("HTTP_X_FORUM_MANAGE") = "1" Then
        Session(DEF_MasterCookies & "Manager") = "manage"
    Else
        Session(DEF_MasterCookies & "Manager") = ""
    End If
End If

Sub GetUserNamePassword''')
        source = replace_once(source, '\tIf GBL_UDT(12) & "" <> ""', '''    If cCur(GBL_UDT(0)) = 1 And Len(Request.ServerVariables("HTTP_X_FORUM_OWNER")) <> 32 Then
        GBL_CHK_Flag = 0
        GBL_UserID = 0
        GBL_CHK_User = ""
        Set Session(DEF_MasterCookies & "UDT") = Nothing
        CheckPass = 0
        Exit Function
    End If
    If GBL_UDT(12) & "" <> ""''')
        # Show the supervisor the way into management before reauthentication.
        # All permission checks, including CheckSupervisorUserName, stay in force.
        nav = 'If CheckSupervisorUserName() = 1 Then\n\t\t\t\t\tResponse.Write "<a href='
        source = replace_once(source, nav, nav.replace('CheckSupervisorUserName() = 1',
                              'Len(Request.ServerVariables("HTTP_X_FORUM_OWNER")) = 32'))
        data = replace_once(source, '\tCheckPass = GBL_UserID\nREM *******Chat Start',
                            '\tCheckPass = GBL_UserID\n\tResponse.AddHeader "X-Forum-Member", CStr(GBL_UserID)\nREM *******Chat Start').encode()
    if path.startswith('inc/css/') and path.endswith('.css'):
        data = data.replace(b"url('../../images/style/extend/01002/2.woff') format('woff'),", b'')
    if path == 'inc/inchtm/top_boardtop.asp':
        data = b'<% Dim Top_BoardTop_UpdateTime : Top_BoardTop_UpdateTime = "2000-01-01"\nSub Top_BoardTop_View\nEnd Sub %>'
    if path == 'inc/inchtm/data_goodassort.asp':
        data = data.split(b'},{', 1)[0] + b'}]'
    if path in ('inc/inchtm/tmp_pic.asp','inc/inchtm/tmp_pic_temp.asp'):
        data = b'20000101000000~~~~split~~~~'
    if path == 'inc/inchtm/boards_side.asp':
        # Do not distribute a developer's cached discussion list.
        data = b'<% Dim Boards_UpdateTime : Boards_UpdateTime = "2000-01-01"\nSub Boars_Side_Box_View\nEnd Sub %>'
    if path in ('inc/inchtm/boardjump.asp', 'inc/inchtm/boardjump2.asp',
                'inc/inchtm/data_boardlist.asp', 'inc/inchtm/boardformovelist.asp'):
        data = data.replace('测试专区'.encode(), b'Default Forum').replace('论坛主区'.encode(), b'Default').replace(b'assort=1\"', b'assort=100\"')
    return data


def pack():
    if OUT.exists():
        shutil.rmtree(OUT)
    assets = OUT / 'assets'
    assets.mkdir(parents=True)
    # Never read a working copy's installed credentials, cached content,
    # upload directory, symlink targets or test fixtures.
    archive = subprocess.check_output(['git', '-C', '..', 'archive', 'HEAD'])
    scripts = {}
    with tarfile.open(fileobj=io.BytesIO(archive)) as release:
        for entry in release:
            path = entry.name.lower()
            extension = Path(path).suffix
            if not entry.isfile() or path.startswith(('test/', 'data/', 'cloudflare/', 'tools/', 'docs/', 'temp/')):
                continue
            if 'upload' in path.split('/') or path.startswith(('article/images/temp/', 'images/temp/')):
                continue
            if path.startswith('install/') and path not in (
                    'install/default.asp', 'install/scripts/install_fun.asp', 'install/scripts/install.css'):
                continue
            if extension not in PUBLIC | {'.asp', '.asa', '.txt'}:
                continue
            data = application(path, release.extractfile(entry).read())
            if extension in PUBLIC:
                dest = assets / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
                if not path.startswith(EDITABLE):
                    continue
            scripts['/www/' + entry.name] = data
    shutil.copyfile(assets / 'images/blank.gif', assets / 'images/null.gif')
    shutil.copyfile('board.css', assets / 'board.css')
    scripts['/www/manage/Database/AuthorizeBackup.asp'] = Path('host/authorize.asp').read_bytes()
    with (OUT / 'private.bin').open('wb') as out:
        for key, data in scripts.items():
            name = key.encode()
            out.write(struct.pack('<HI', len(name), len(data)))
            out.write(name)
            out.write(data)
    (OUT / 'schema.txt').write_text(json.dumps(schema(), ensure_ascii=False))


if __name__ == '__main__':
    pack()
