#!/usr/bin/env bash
# Compile only the pinned host interpreter and test in disposable network namespaces.
set -euo pipefail
[[ $GITHUB_ACTIONS == true && $RUNNER_OS == Linux ]]
here=$(cd "$(dirname "$0")" && pwd)
src=$(realpath "$1")
work=$(mktemp -d "$RUNNER_TEMP/smartwan-check.XXXXXXXX")
cd "$work"
node "$here/verify.mjs" "$src" "$work"
for test in "$here"/tests/*.mjs; do node "$test" "$src"; done
(cd "$src" && python3 -B -m unittest discover -s tests)
if ! command -v nft || ! pkg-config --exists json-c; then
    sudo apt-get -qq update
    sudo apt-get -qq install -y --no-install-recommends nftables libjson-c-dev
fi
rev=85922056ef7abeace3cca3ab28bc1ac2d88e31b1
git init -q uc
git -C uc fetch -q --depth=1 https://github.com/jow-/ucode.git "$rev"
git -C uc checkout -q --detach "$rev"
test "$(git -C uc rev-parse HEAD)" = "$rev"
cmake -S uc -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$work/host" \
    -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_INSTALL_RPATH="$work/host/lib" \
    -DUBUS_SUPPORT=OFF -DUCI_SUPPORT=OFF -DULOOP_SUPPORT=OFF -DLOG_SUPPORT=OFF \
    -DRTNL_SUPPORT=OFF -DNL80211_SUPPORT=OFF -DDIGEST_SUPPORT=OFF -DRESOLV_SUPPORT=OFF
cmake --build build --target install --parallel "$(nproc)"
bundle="$src/smartwan/files/usr/sbin/smartwand"
host/bin/ucode -c -o daemon.ucb "$bundle"
test "$(tail -n1 "$bundle")" = 'd_main();'
sed '$d' "$bundle" > test.uc
cat "$here/native.uc" >> test.uc
cat "$here/health-native.uc" >> test.uc
nft --version
ip -V
sudo --preserve-env=GITHUB_ACTIONS,RUNNER_OS unshare --net -- bash -eu <<'NET'
[[ $GITHUB_ACTIONS == true && $RUNNER_OS == Linux && ! /proc/self/ns/net -ef /proc/1/ns/net ]]
[[ $(ip -o link show | wc -l) == 1 ]]
ip link add fake0 type dummy
ip link add fake1 type dummy
ip link set fake0 up
ip link set fake1 up
ip addr add 198.51.100.2/24 dev fake0
ip addr add 192.0.2.2/24 dev fake1
trap 'ip -4 -N -o rule show; ip -4 -N -o route show table all' EXIT
host/bin/ucode test.uc
ip route get 203.0.113.42 mark 0x10000000 | grep -F 'dev fake0'
ip route get 203.0.113.42 mark 0x11000000 | grep -F 'dev fake1'
NET
sudo --preserve-env=GITHUB_ACTIONS,RUNNER_OS unshare --net -- bash "$here/nft-smoke.sh" "$work"
