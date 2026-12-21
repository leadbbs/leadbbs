"""Copy just the public skin from the checked-out release and the guest demo styles."""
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
for link in re.findall(r'url\(([^)]+)\)', (root / css).read_text(), re.I):
    name = link.strip("'\"").lower().split('?')[0]
    if name.startswith('../../images/') and (root / name[6:]).is_file():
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
skin.write_text(skin.read_text().replace("url('../../images/style/extend/01002/2.woff') format('woff'),", ""))
