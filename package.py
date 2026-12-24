"""Builds the Chromium and Firefox packages from extension/.

    python package.py              folders and ZIP files in dist/
    python package.py --out DIR    the same somewhere else, for example for a test
"""
import argparse
import copy
import json
from pathlib import Path
import shutil
import zipfile

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / 'extension'
FIREFOX_ID = 'hotswap-for-claude@extension'
# Entries only one browser knows. The source manifest carries both, so the
# folder itself loads in either while developing.
CHROMIUM_ONLY = ('minimum_chrome_version', 'side_panel')


def load_manifest():
    manifest = json.loads((SOURCE / 'manifest.json').read_text(encoding='utf-8'))
    description = manifest['description']
    if len(description) > 132:
        raise SystemExit(f'The description has {len(description)} characters. The Chrome Web Store allows 132.')
    return manifest


def chromium_manifest(source):
    manifest = copy.deepcopy(source)
    manifest['background'] = {'service_worker': 'background.js', 'type': 'module'}
    return manifest


def firefox_manifest(source):
    manifest = {key: value for key, value in copy.deepcopy(source).items() if key not in CHROMIUM_ONLY}
    manifest['permissions'].remove('sidePanel')
    manifest['background'] = {'scripts': ['background.js'], 'type': 'module'}
    # Firefox closes a popup when a file is picked. The sidebar shows the same page and stays.
    manifest['sidebar_action'] = {
        'default_panel': source['side_panel']['default_path'], 'default_title': source['name'],
        'default_icon': source['action']['default_icon'], 'open_at_install': False,
    }
    manifest['browser_specific_settings'] = {'gecko': {
        'id': FIREFOX_ID, 'strict_min_version': '142.0',
        # Nothing leaves the browser by itself. background/consent.js asks for these when a person connects a service.
        'data_collection_permissions': {'required': ['none'], 'optional': ['websiteContent', 'personalCommunications', 'personallyIdentifyingInfo']},
    }}
    return manifest


def write_zip(folder, target):
    """The same files always give the same archive."""
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in sorted(folder.rglob('*')):
            if path.is_file():
                entry = zipfile.ZipInfo(path.relative_to(folder).as_posix(), (2026, 1, 1, 0, 0, 0))
                entry.compress_type = zipfile.ZIP_DEFLATED
                entry.external_attr = 0o644 << 16
                archive.writestr(entry, path.read_bytes())


def build(out):
    source = load_manifest()
    version = source['version']
    out.mkdir(parents=True, exist_ok=True)
    for browser, manifest in (('chrome', chromium_manifest(source)), ('firefox', firefox_manifest(source))):
        folder = out / browser
        shutil.rmtree(folder, ignore_errors=True)
        shutil.copytree(SOURCE, folder)
        shutil.copy2(ROOT / 'LICENSE', folder / 'LICENSE')
        (folder / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
        target = out / f'hotswap-for-claude-{browser}-v{version}.zip'
        write_zip(folder, target)
        print(f'{target.name}: {target.stat().st_size:,} bytes')
    # The plain name has always been the Chromium package.
    shutil.copy2(out / f'hotswap-for-claude-chrome-v{version}.zip', out / f'hotswap-for-claude-v{version}.zip')
    return version


if __name__ == '__main__':
    options = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    options.add_argument('--out', type=Path, default=ROOT / 'dist')
    print(f'Built v{build(options.parse_args().out.resolve())}')
