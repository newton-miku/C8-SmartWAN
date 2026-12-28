#!/usr/bin/env python3
"""Generate just the C8 SmartWAN profile, without a firmware build or device access."""
import argparse
from hashlib import sha256
from pathlib import Path
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
import zipfile

CI = Path(__file__).resolve().parent
REV = '325074622b99a6630e460ca12c0c1d109e7db53e'
ARCHIVE_SHA = '775c89ad804b6de917e3712ec28c6ffe42ed41c786bf4399f27625ede1fe0f5a'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, help='Pinned SmartWAN v1.2.2-r3 archive for offline use')
    parser.add_argument('--out', type=Path, default=CI.parent / 'artifacts')
    parser.add_argument('--linux-check', action='store_true', help='Run extra CI-only Linux namespace checks')
    args = parser.parse_args()
    with TemporaryDirectory() as tmp:
        base = Path(tmp)
        if args.archive:
            if sha256(args.archive.read_bytes()).hexdigest() != ARCHIVE_SHA:
                raise SystemExit('Archive does not match the pinned source')
            with tarfile.open(args.archive, 'r:gz') as tar:
                tar.extractall(base, filter='data')
            source, = base.iterdir()
        else:
            source = base / 'smartwan'
            subprocess.run(['git', 'init', '-q', source], check=True)
            subprocess.run(['git', 'fetch', '-q', '--depth=1',
                            'https://github.com/gzq7657/smartwan.git', REV], cwd=source, check=True)
            subprocess.run(['git', '-c', 'core.autocrlf=false', 'checkout', '-q', '--detach', REV],
                           cwd=source, check=True)
        subprocess.run([sys.executable, '-X', 'utf8', CI / 'smartwan/prepare.py', source], check=True)
        if args.linux_check:
            subprocess.run(['bash', CI / 'smartwan/linux-check.sh', source], check=True)
        else:
            subprocess.run(['node', CI / 'smartwan/verify.mjs', source], check=True)
        config = (source / 'smartwan/files/etc/config/smartwan').read_bytes()
    digest = sha256(config).hexdigest()
    args.out.mkdir(exist_ok=True, parents=True)
    dest = args.out / f'C8-SmartWAN-profile-1.2.2-r4-{digest[:12]}.zip'
    with zipfile.ZipFile(dest, 'w', compression=zipfile.ZIP_DEFLATED) as pkg:
        pkg.writestr('smartwan.uci', config)
        pkg.writestr('SHA256SUMS', f'{digest}  smartwan.uci\n')
        pkg.writestr('README.txt', """仅供使用 C8 定制版 SmartWAN 和 LuCI 1.2.2-r4 的设备核对规则。
该预设使用新版线路池和路由标记。请勿导入原厂 Manper、旧版 1.2.2-r3 或未打补丁的 SmartWAN。
此文件包没有固件、安装器、拨号密码或节点身份。
先备份目标设备的当前分流配置，再比对 smartwan.uci 中变动的条目。
该文件为完整的默认预设，分流总开关关闭。直接覆盖会丢失现有自定义规则。
只需要调整域名、权重和丢包阈值时，可以在该定制固件的 LuCI 中逐项修改。
""")
    print(dest)


if __name__ == '__main__':
    main()
