"""Checks the finished packages in dist/ against the source, file by file, and
the store kits next to them where those private folders exist."""
import hashlib
import json
from pathlib import Path
import re
import struct
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import package  # noqa: E402

SOURCE, DIST = ROOT / 'extension', ROOT / 'dist'
source = package.load_manifest()
version = source['version']
changelog = (ROOT / 'CHANGELOG.md').read_text(encoding='utf-8')


def check(condition, problem):
    if not condition:
        raise SystemExit(f'FAIL {problem}')


def notes():
    """The same part of the changelog that the release workflow publishes."""
    found = re.search(r'##\s*\[v?' + re.escape(version) + r'\][^\n]*\n(.*?)(?=\n##\s*\[|\Z)', changelog, re.DOTALL)
    check(found and found.group(1).strip(), f'CHANGELOG.md says nothing about v{version}')
    return found.group(1).strip()


def packages():
    names = {path.relative_to(SOURCE).as_posix() for path in SOURCE.rglob('*') if path.is_file()} | {'LICENSE'}
    for browser, wanted in (('chrome', package.chromium_manifest(source)), ('firefox', package.firefox_manifest(source))):
        path = DIST / f'hotswap-for-claude-{browser}-v{version}.zip'
        check(path.is_file(), f'{path.name} is missing. Run python package.py')
        with zipfile.ZipFile(path) as archive:
            check(archive.testzip() is None, f'{path.name} is damaged')
            check(sorted(archive.namelist()) == sorted(names), f'{path.name} has other files than the source')
            check(json.loads(archive.read('manifest.json')) == wanted, f'{path.name} has an old manifest')
            for name in names - {'manifest.json'}:
                original = ROOT / name if name == 'LICENSE' else SOURCE / name
                check(archive.read(name) == original.read_bytes(), f'{path.name} has an old {name}')
        data = path.read_bytes()
        yield {'browser': browser, 'package': path.name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'packagedFiles': len(names)}
    check((DIST / f'hotswap-for-claude-v{version}.zip').read_bytes() == (DIST / f'hotswap-for-claude-chrome-v{version}.zip').read_bytes(), 'the plain package differs from the Chrome one')


def store_kits():
    for browser, size in (('chrome', (1280, 800)), ('firefox', (2400, 1800))):
        folder, name = ROOT / 'store-assets' / f'v{version}' / browser, f'hotswap-for-claude-{browser}-v{version}.zip'
        check((folder / name).read_bytes() == (DIST / name).read_bytes(), f'the {browser} kit has an old package')
        check((folder / 'RELEASE_NOTES.md').read_text(encoding='utf-8').strip() == notes(), f'the {browser} kit has old release notes')
        check((folder / 'CHANGELOG.md').read_text(encoding='utf-8') == changelog, f'the {browser} kit has an old changelog')
        shots = sorted(folder.glob(f'screenshot_*_{size[0]}x{size[1]}.png'))
        check(len(shots) == 5, f'the {browser} kit needs five screenshots')
        for shot in shots:
            data = shot.read_bytes()
            check(data[:8] == b'\x89PNG\r\n\x1a\n' and struct.unpack('>II', data[16:24]) == size, f'{shot.name} is not a PNG of {size[0]} by {size[1]}')
        with zipfile.ZipFile(folder / f'hotswap-{browser}-upload-kit.zip') as kit:
            check(kit.testzip() is None and kit.read(name) == (DIST / name).read_bytes(), f'the {browser} upload kit has an old package')


text, records = notes(), list(packages())
print(f'PASS packages of v{version}: the source files, the right manifests, release notes of {len(text)} characters')
if (ROOT / 'store-assets' / f'v{version}').is_dir():
    store_kits()
    print('PASS store kits')
else:
    print('skip store kits: not in this copy of the project')
(ROOT / 'docs/security/release-package-results.json').write_text(json.dumps({'version': version, 'ok': True, 'packages': records}, indent=2) + '\n', encoding='utf-8', newline='\n')
