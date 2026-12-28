#!/usr/bin/env python3
"""Validate the image profile before compiling. Export only vetted artifacts."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil

PROFILE = 'nradio_c8-668gl'
PREFIX = 'immortalwrt-mediatek-filogic-' + PROFILE
REQUIRED = """
luci-app-wtmodem luci-app-cellscan luci-compat luci-lua-runtime luci-lib-nixio
fanctl ledctl kmod-hwmon-pwmfan kmod-gpio-pwm kmod-leds-gpio kmod-ledtrig-network
smartwan luci-app-smartwan conntrack ip-full firewall4 nftables-json kmod-nft-fib
dnsmasq-full ppp ppp-mod-pppoe odhcp6c odhcpd-ipv6only
mosdns luci-app-mosdns geo2txt v2ray-geoip v2ray-geosite
kmod-tun tailscale luci-app-tailscale-community
""".split()
OPTIONAL = 'kmod-oaf appfilter luci-app-appfilter luci-i18n-appfilter-zh-cn'.split()
REJECT = set('ip-tiny dnsmasq mwan3 luci-app-mwan3'.split())


def require(cond, reason):
    if not cond:
        raise SystemExit(f'::error::{reason}')


def geo(folder):
    sets = json.loads((folder / 'sets.json').read_bytes())['sets']
    expected = {f'{n}_v{v}' for n in ('cn', 'isp_telecom', 'isp_mobile', 'isp_unicom', 'isp_cernet')
                for v in (4, 6)}
    require(set(sets) == expected, 'Missing operator sets')
    for key, meta in sets.items():
        data = (folder / (key + '.nft')).read_bytes()
        require(len(data) == meta['bytes'] and meta['elements'] > 0, 'Invalid GEO set ' + key)


def configure(tree, oaf):
    config = tree / '.config'
    data = config.read_text(encoding='utf8')
    for line in data.splitlines():
        require(not line.strip() or line.startswith('#') or re.match(r'^CONFIG_[\w.-]+=', line),
                'Invalid Kconfig line')
    if not oaf:
        for pkg in OPTIONAL + ['kmod-ipt-conntrack']:
            sym = 'CONFIG_PACKAGE_' + pkg
            data = data.replace(sym + '=m\n', '# ' + sym + ' is not set\n')
    config.write_text(data, encoding='utf8', newline='\n')
    geo(tree / 'files/usr/share/smartwan/data')


def resolved(tree, oaf):
    lines = (tree / '.config').read_text(encoding='utf8').splitlines()
    devices = [v for v in lines if v.startswith('CONFIG_TARGET_') and '_DEVICE_' in v and v.endswith('=y')]
    require(devices == [f'CONFIG_TARGET_mediatek_filogic_DEVICE_{PROFILE}=y'], 'Unexpected device selection')
    require('CONFIG_PACKAGE_dnsmasq_full_nftset=y' in lines, 'Missing dnsmasq nftset')
    for pkg in REQUIRED:
        require(f'CONFIG_PACKAGE_{pkg}=y' in lines, f'Missing built-in {pkg}')
    for pkg in REJECT | set(OPTIONAL):
        require(f'CONFIG_PACKAGE_{pkg}=y' not in lines, f'Unexpected built-in {pkg}')
    for pkg in OPTIONAL:
        require((f'CONFIG_PACKAGE_{pkg}=m' in lines) == oaf, f'Unexpected module selection {pkg}')
    if oaf:
        require(any('CONFIG_PACKAGE_kmod-ipt-conntrack=' + v in lines for v in 'my'),
                'Missing OAF conntrack dependency')
    print(f'{PROFILE}: {len(REQUIRED)} required packages enabled. OAF add-ons: {oaf}')


def export(tree, oaf):
    target = tree / 'bin/targets/mediatek/filogic'
    firmware = tree.parent / 'firmware'
    firmware.mkdir()
    manifest = target / (PREFIX + '.manifest')
    packages = {line.split(' - ')[0]: line.partition(' - ')[2] for line in manifest.read_text().splitlines()}
    require(set(REQUIRED) <= packages.keys(), 'Missing from manifest: ' + str(set(REQUIRED) - packages.keys()))
    require(not (packages.keys() & (REJECT | set(OPTIONAL))), 'Conflict in image manifest')
    versions = {'smartwan': '1.2.2-r4', 'luci-app-smartwan': '1.2.2-r4',
                'mosdns': '5.3.4-r15', 'tailscale': '1.104.1-r1'}
    for pkg, version in versions.items():
        require(packages[pkg] == version, f'{pkg} version mismatch: {packages[pkg]}')
    image = target / (PREFIX + '-squashfs-sysupgrade.bin')
    ram = target / (PREFIX + '-initramfs-kernel.bin')
    require(image.is_file() and 0 < image.stat().st_size <= 128 * 1024 * 1024, 'Missing or oversized sysupgrade')
    require(ram.is_file() and ram.stat().st_size > 0, 'Missing initramfs kernel')
    profiles = target / 'profiles.json'
    info = json.loads(profiles.read_bytes())
    require('nradio,c8-668gl' in info['profiles'][PROFILE]['supported_devices'], 'Wrong device metadata')
    meta = {im['name']: im for im in info['profiles'][PROFILE]['images']}
    for artifact in (image, ram):
        require(meta[artifact.name]['sha256'] == hashlib.sha256(artifact.read_bytes()).hexdigest(),
                'Image checksum mismatch: ' + artifact.name)
    require(info['arch_packages'] == 'aarch64_cortex-a53', 'Wrong package architecture')
    for src in [manifest, image, ram, profiles, target / 'version.buildinfo', target / 'feeds.buildinfo',
                target / 'config.buildinfo', tree.parent / 'sources.txt', tree.parent / 'resolved.config']:
        shutil.copy2(src, firmware / src.name)
    if oaf:
        # Keep all same-build APKs, indexes and the public key for offline dependencies.
        # Signing secrets and the rest of the build tree are never exported.
        dest = firmware / 'offline'
        items = list((tree / 'bin/packages').rglob('*.apk')) + list((target / 'packages').rglob('*.apk'))
        for pkg in OPTIONAL + ['kmod-ipt-conntrack']:
            require(any(p.name.startswith(pkg + '-') and p.name[len(pkg) + 1].isdigit() for p in items),
                    f'Missing offline APK {pkg}')
        for src in items:
            dst = dest / src.relative_to(tree / 'bin')
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        for index in (tree / 'bin').rglob('packages.adb'):
            dst = dest / index.relative_to(tree / 'bin')
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(index, dst)
        for key in (tree / 'public-key.pem', tree / 'key-build.pub'):
            if key.is_file() and b'PRIVATE KEY' not in key.read_bytes():
                shutil.copy2(key, dest / key.name)
    checks = []
    for p in sorted(firmware.rglob('*')):
        if p.is_file():
            checks.append(hashlib.sha256(p.read_bytes()).hexdigest() + '  ' + p.relative_to(firmware).as_posix())
    (firmware / 'SHA256SUMS').write_text('\n'.join(checks) + '\n')
    print(f'Validated and exported {len(checks)} files, sysupgrade {image.stat().st_size:,} bytes')


if __name__ == '__main__':
    import os
    parser = argparse.ArgumentParser()
    parser.add_argument('stage', choices=['configure', 'resolved', 'export'])
    parser.add_argument('tree', type=Path)
    args = parser.parse_args()
    {'configure': configure, 'resolved': resolved, 'export': export}[args.stage](
        args.tree.resolve(), os.environ.get('WITH_OAF', 'true') == 'true')
