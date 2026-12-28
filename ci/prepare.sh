#!/usr/bin/env bash
# Run in a clean checkout on the Linux runner. Work tree and feeds are disposable.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$1
mkdir -p "$work"
work=$(cd "$work" && pwd)
ow="$work/openwrt"
fetch() {
    local repo=$1 rev=$2 dest=$3
    git init -q "$dest"
    git -C "$dest" remote add origin "https://github.com/$repo.git"
    git -C "$dest" fetch --quiet --depth 1 origin "$rev"
    git -C "$dest" checkout --quiet --detach FETCH_HEAD
    test "$(git -C "$dest" rev-parse HEAD)" = "$rev"
    printf '%s %s\n' "$repo" "$rev" >> "$work/sources.txt"
}

# ImmortalWrt v25.12.2, SmartWAN v1.2.2-r3, sbwml v5.3.4-r15.
fetch immortalwrt/immortalwrt 4fc16f2985a358bd43bb522e43f05395fcbd6ed5 "$ow"
fetch gzq7657/smartwan 325074622b99a6630e460ca12c0c1d109e7db53e "$work/smartwan"
fetch sbwml/luci-app-mosdns dbdd91ab8ac8b079b6a3ca1a48d99e970d17111b "$work/dns"
fetch jerrykuku/luci-theme-argon 2480bac3c54b6dddcbef463b7bb106230deac9ae "$ow/package/luci-theme-argon"
fetch jerrykuku/luci-app-argon-config 9f096c916c16be8075610dd137d3b18982f81f1e "$ow/package/luci-app-argon-config"

python3 "$root/ci/smartwan/prepare.py" "$work/smartwan"
node "$root/ci/smartwan/verify.mjs" "$work/smartwan"
cd "$ow"
for patch in "$root"/patches/*.patch; do
    git apply --verbose "$patch"
done
cmp feeds.conf.default "$root/ci/feeds.lock"
cp "$root/ci/feeds.lock" feeds.conf
printf '\nsrc-link nrlocal %s/packages\nsrc-link c8wan %s/smartwan\n' "$root" "$work" >> feeds.conf
./scripts/feeds update -a
while read -r type name url; do
    [[ $type = src-git ]] || continue
    rev=$(git -C "feeds/$name" rev-parse HEAD)
    test "$rev" = "$(cut -d'^' -f2 <<< "$url")"
    printf '%s %s\n' "$name" "$rev" >> "$work/sources.txt"
done < "$root/ci/feeds.lock"

# Replace stock MosDNS, avoiding duplicate init scripts. Keep the procd files
# from the pinned Tailscale package, use the existing node's exact version.
mv feeds/packages/net/mosdns "$work/stock-mosdns"
cp -a "$work/dns/mosdns" feeds/packages/net/
cp -a "$work/dns/geo2txt" "$work/dns/luci-app-mosdns" package/
cp "$root/ci/tailscale.mk" feeds/packages/net/tailscale/Makefile
test -s feeds/packages/net/tailscale/files/tailscale.init
test -s feeds/packages/net/tailscale/files/tailscale.conf
./scripts/feeds update -i packages
./scripts/feeds install -a
for pkg in luci-app-cellscan luci-app-wtmodem fanctl ledctl; do
    test -s "package/feeds/nrlocal/$pkg/Makefile"
done
for pkg in smartwan luci-app-smartwan; do
    test -s "package/feeds/c8wan/$pkg/Makefile"
done

# Force a new metadata scan, since target and package files have changed.
rm -f tmp/.packageinfo tmp/.config-package.in tmp/.targetinfo tmp/.config-target.in \
      tmp/.packagedirs tmp/.packagedirs.tmp tmp/.targetdirs tmp/.targetinfo.tmp
cp -a "$root/files" .
cp "$root/.config" .
python3 "$root/ci/check.py" configure "$ow"
if [[ ${HOST_BPF:-false} == true ]]; then
    bash "$root/ci/host-bpf.sh" .config
fi
use_host=false
if grep -qx CONFIG_BPF_TOOLCHAIN_HOST=y .config; then use_host=true; fi
make defconfig
if [[ $use_host == true ]]; then
    grep -qx CONFIG_BPF_TOOLCHAIN_HOST=y .config
    grep -qx CONFIG_USE_LLVM_HOST=y .config
    grep -qx 'CONFIG_BPF_TOOLCHAIN_HOST_PATH="/usr/lib/llvm-18"' .config
    if grep -Exq 'CONFIG_(USE_LLVM_BUILD|BUILD_ALL_HOST_TOOLS|BPF_TOOLCHAIN_BUILD_LLVM)=y' .config; then
        echo "::error::Unexpected LLVM source build"
        exit 1
    fi
    /usr/lib/llvm-18/bin/clang --version >> "$work/sources.txt"
fi
python3 "$root/ci/check.py" resolved "$ow"
cp .config "$work/resolved.config"
./scripts/diffconfig.sh > "$work/diffconfig"
df -h .
