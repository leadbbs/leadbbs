"""Publish the guest skin and native assets for the owner's editor and settings."""
import re
import shutil
from pathlib import Path

root = Path('.build/assets')
out = Path('.stage/demo-assets')
dist = Path('.stage/public-dist')
if dist.exists():
    shutil.rmtree(dist)
if out.exists():
    shutil.rmtree(out)
out.mkdir(parents=True)
shutil.copyfile('demo.css', out / 'demo.css')
css = 'inc/css/01002.css'
assets = {css, 'images/blank.gif', 'images/logo.gif', 'images/state/tpc.gif', 'images/expand_blank.gif',
          'images/sxmg/ofmale.gif', 'images/face/0000.gif', 'images/lvstar/level0.gif'}
assets.update({
    'images/style/0_1/edit_icon.gif', 'manage/inc/manage.css', 'inc/js/common.js', 'inc/js/jquery.js', 'inc/js/boardlist.js',
    'inc/js/ad.js', 'inc/js/writecapture/writecapture.js', 'inc/js/writecapture/jquery.writecapture.js',
    'inc/js/jquery.easyui.js', 'inc/js/easyui/easyui.css',
    'inc/js/jplayer/css/blue.css', 'inc/js/jplayer/js/jquery.jplayer.js', 'inc/js/jplayer/js/lrc.js',
    'a/inc/edit.js', 'a/inc/leadcode.js', 'a/inc/leadedit.js',
    'a/edit/img.js', 'a/edit/media.js', 'a/edit/selcolor.js', 'a/edit/symbol.js', 'a/edit/table.js',
})
# Many editor icons and topic images are selected dynamically. Only copy image
# files directly in these release directories, never uploaded or temporary files.
images = {'.gif', '.png', '.jpg', '.jpeg', '.bmp', '.ico'}
for folder in ('images', 'images/app', 'images/boardtopic', 'images/bf', 'images/face', 'images/filetype',
               'images/font', 'images/frame', 'images/lvstar', 'images/ol', 'images/pub',
               'images/state', 'images/sxmg', 'images/tc', 'images/ubb', 'images/ubbicon',
               'images/style/0', 'images/style/extend/01002',
               'a/inc/pic', 'manage/pic', 'inc/js/easyui/images', 'inc/js/jplayer/css'):
    for src in (root / folder).iterdir():
        if src.suffix in images and src.is_file():
            assets.add(src.relative_to(root).as_posix())
for sheet in (css, 'manage/inc/manage.css'):
    for link in re.findall(r'url\(([^)]+)\)', (root / sheet).read_text(), re.I):
        name = link.strip("'\"").lower().split('?')[0]
        if name.startswith('../../images/') and (root / name[6:]).is_file():
            path = Path(name[6:])
            if (path.suffix in images | {'.ttf', '.eot', '.woff'} and
                    not {'..', 'upload', 'temp'}.intersection(path.parts)):
                assets.add(name[6:])
for asset in assets:
    src = root / asset
    if not src.resolve().is_relative_to(root.resolve()):
        raise ValueError('Unexpected skin path')
    if not src.exists():
        print('Missing asset', asset)
        continue
    dest = out / asset
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dest)
# The original stylesheet names an absent WOFF file before its bundled TTF.
skin = out / css
skin.write_text(skin.read_text().replace("edit_icon.gif?1", "edit_icon.gif").replace("url('../../images/style/extend/01002/2.woff') format('woff'),", ""))

# The native editor normally saves every draft in persistent browser storage.
# A private publishing session should never leave drafts on a shared browser.
editor = out / 'a/inc/leadedit.js'
editor.write_text(editor.read_text().replace('setInterval(edit_autosave, 3000);', '')
                  .replace('localStorage', 'sessionStorage'))
