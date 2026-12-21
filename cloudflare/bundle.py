"""Assemble the ASP virtual filesystem for local tests, private staging or the public forum."""
from pathlib import Path
import json
import posixpath
import re
import secrets
import shutil
import sqlite3
import struct
import subprocess
import sys

from sqlite import seed

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_SITE = sys.argv[1:] == ['--public']
STAGING = PUBLIC_SITE or sys.argv[1:] == ['--stage']
BUILD = ROOT / 'cloudflare' / ('.stage' if STAGING else '.build')
ASSETS = BUILD / 'assets'
PUBLIC = {'.gif', '.png', '.jpg', '.jpeg', '.bmp', '.ico', '.js', '.css', '.svg',
          '.swf', '.mp3', '.ttf', '.eot', '.htm', '.html', '.wasm', '.xml'}
OWNER_PAGES = (
    'a/a2.asp', 'a/editannounce.asp', 'a/emot.asp', 'user/number.asp',
    'a/edit/icon.asp', 'a/edit/img.asp', 'a/edit/media.asp', 'a/edit/symbol.asp', 'a/edit/table.asp',
    'manage/default.asp',
    'manage/forumboard/forumboardmanage.asp', 'manage/forumboard/forumboardjoin.asp',
    'manage/forumboard/forumboardmodify.asp', 'manage/forumboard/forumboardassort.asp',
    'manage/forumcategory/forumcategorymanage.asp',
)


def fixture():
    db = sqlite3.connect(':memory:')
    with db:
        seed(db, (ROOT / 'test/fixtures/seed.sql').read_text())
        if STAGING:
            from stage_seed import stage_seed
            stage_seed(db)
    # transactionSync wraps the whole fixture in the Durable Object.
    statements = [s for s in db.iterdump() if s not in ('BEGIN TRANSACTION;', 'COMMIT;')]
    db.close()
    destination = 'seed.txt' if STAGING else 'seed.json'
    (BUILD / destination).write_text(json.dumps(statements, ensure_ascii=False))


def guest_page(path, data):
    """Render the read-only sidebar from SQL without rewriting an ASP include."""
    if path not in ('boards.asp', 'b/b.asp'):
        return data
    text, n = re.subn(r'<!--#include file="(?:\.\./)?inc/IncHtm/Boards_Side\.asp"-->', '', data.decode())
    if n != 1:
        raise ValueError(f'Unexpected sidebar in {path}')
    if path == 'boards.asp':
        # Keep the original Boards_Side_Setup.asp query and Response.Write.
        # Skip the five-minute cache writer and its on-disk cache check.
        start = text.index('Sub Boars_Side_Box_MakeFile(side)')
        end = text.index('Str = "<" & "%"', start)
        text = (text[:start] + text[start:end].replace('Boars_Side_Box_MakeFile', 'Boars_Side_Box') +
                'End Sub\n\n' + text[text.index('Sub Main', end):])
    return text.encode()


def site_scripts(entries):
    """Package only the approved pages and their transitive static includes."""
    files = {name.lower(): name for name in entries}
    includes = re.compile(rb'<!--\s*#include\s+(file|virtual)\s*=\s*["\']([^"\']+)["\']', re.I)
    result = {}
    pending = ['/www/' + name for name in (
        'global.asa', 'index.asp', 'default.asp', 'boards.asp', 'b/b.asp', 'a/a.asp')]
    if PUBLIC_SITE:
        pending.extend('/www/' + name for name in OWNER_PAGES)
    while pending:
        key = pending.pop()
        name = files.get(key)
        if PUBLIC_SITE and not name:
            raise ValueError('Missing public forum script ' + key)
        if not name or name in result:
            continue
        result[name] = entries[name]
        for kind, target in includes.findall(entries[name]):
            target = target.decode().lower().replace(chr(92), '/')
            base = '/www' if kind.lower() == b'virtual' else posixpath.dirname(key)
            pending.append(posixpath.normpath(posixpath.join(base, target.lstrip('/'))))
    return result


def configure(data, settings):
    config = data.decode()
    for name, value in settings.items():
        literal = str(value) if isinstance(value, int) else '"' + value + '"'
        config, count = re.subn(rf'(?im)^(const {name}\s*=\s*).*$',
                                lambda m: m[1] + literal, config)
        if count != 1:
            raise ValueError('Unexpected setting ' + name)
    return config.encode()


def bundle():
    # The public build has its own static allowlist and directory in demo-assets.py.
    if not PUBLIC_SITE:
        if ASSETS.exists():
            shutil.rmtree(ASSETS)
        ASSETS.mkdir(parents=True)
    entries = {}
    paths = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().split('\0')
    for path in sorted(filter(None, paths)):
        f = ROOT / path
        # The release also aliases NULL.GIF to blank.GIF, beyond case variations.
        if f.is_symlink() and (f.resolve() != (ROOT / 'images/blank.GIF').resolve()
                               or path.lower() != 'images/null.gif'):
            continue
        if not f.is_file():
            continue
        key = path.lower()
        if key.startswith(('cloudflare/', '.github/', 'docs/', 'install/', 'tools/', 'data/')):
            continue
        if STAGING and key.startswith(('test/', '_test/')):
            continue
        if STAGING and not PUBLIC_SITE and key.startswith(('manage/', 'user/')):
            continue
        if PUBLIC_SITE and ('upload' in key.split('/') or f.suffix.lower() not in {'.asp', '.asa'}):
            continue
        if key.startswith('test/') and not key.startswith('test/browser/helpers/'):
            continue
        if f.suffix.lower() in PUBLIC:
            # Only publish assets recognized by the read-only staging gateway.
            if STAGING and key not in {'images/blank.gif', 'images/logo.gif', 'inc/css/01002.css',
                                       'inc/js/common.js', 'inc/js/jquery.js', 'inc/js/boardlist.js'}:
                continue
            dest = ASSETS / key
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(f, dest)
        elif f.suffix.lower() not in {'.asp', '.asa', '.txt', '.gitkeep'}:
            continue
        # Ruffle's two Wasm binaries are only needed in the browser.
        if key.startswith('inc/ruffle/'):
            continue
        if key == 'inc/bbssetup.asp':
            data = subprocess.check_output([sys.executable, 'sqlite.py', '--config',
                                           '../test/fixtures/BBSSetup.ci.asp', 'sqlite:worker'])
            if STAGING:
                settings = {
                    'DEF_SupervisorUserName': ',wool,' if PUBLIC_SITE else '',
                    'DEF_MasterCookies': 'leadbbs_owner' if PUBLIC_SITE else 'leadbbs_stage',
                    'DEF_TopAdString': '', 'DEF_DownKey': secrets.token_hex(24),
                }
                if PUBLIC_SITE:
                    settings['DEF_EnableUpload'] = 0
                data = configure(data, settings)
        else:
            data = f.read_bytes()
        if PUBLIC_SITE and key == 'manage/default.asp':
            from owner_asp import owner_dashboard
            data = owner_dashboard(data)
        if PUBLIC_SITE and key == 'inc/inchtm/bottom_ad.asp':
            data = b''
        if PUBLIC_SITE and key == 'inc/user_setup.asp':
            data = configure(data, {'LMT_EnableRegNewUsers': 0})
        if PUBLIC_SITE and key == 'inc/board_popfun.asp':
            from owner_asp import owner_bridge
            data = owner_bridge(data)
        entries['/www/' + path] = guest_page(key, data) if STAGING else data
    if STAGING:
        entries = site_scripts(entries)
    else:
        entries['/www/manage/Database/AuthorizeBackup.asp'] = Path('host/authorize.asp').read_bytes()
    with (BUILD / 'private.bin').open('wb') as out:
        for name, data in entries.items():
            path = name.encode()
            out.write(struct.pack('<HI', len(path), len(data)))
            out.write(path)
            out.write(data)


if __name__ == '__main__':
    if sys.argv[1:] and not STAGING:
        raise SystemExit('Usage: python3 bundle.py [--stage | --public]')
    if STAGING and not PUBLIC_SITE and (BUILD / 'dist').exists():
        shutil.rmtree(BUILD / 'dist')
    BUILD.mkdir(exist_ok=True)
    fixture()
    bundle()
