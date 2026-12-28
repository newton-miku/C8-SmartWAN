#!/usr/bin/env bash
# Probe the LLVM commands used by ImmortalWrt 25.12.2 include/bpf.mk.
set -euo pipefail
config=$1
prefix=/usr/lib/llvm-18
bin=$prefix/bin
probe=$(mktemp -d)
trap 'rm -f "$probe"/check.{bc,opt,ll,o} && rmdir "$probe"' EXIT
run_probe() {
    local tool major
    for tool in clang opt llvm-dis llc llvm-strip; do
        test -x "$bin/$tool" || return 1
    done
    major=$("$bin/clang" --target=bpfel -dM -E - </dev/null |
        awk '$2 == "__clang_major__" { print $3 }') || return 1
    [[ $major =~ ^[0-9]+$ ]] || return 1
    (( major >= 12 )) || return 1
    printf 'int c8_check(void *ctx) { return 0; }\n' |
        "$bin/clang" -x c -g -target mips64el-linux-gnu -O2 -emit-llvm \
        -Xclang -disable-llvm-passes -c - -o "$probe/check.bc" || return 1
    "$bin/opt" -O2 -mtriple=bpfel < "$probe/check.bc" > "$probe/check.opt" || return 1
    "$bin/llvm-dis" < "$probe/check.opt" > "$probe/check.ll" || return 1
    "$bin/llc" -march=bpfel -mcpu=v3 -filetype=obj -o "$probe/check.o" < "$probe/check.ll" || return 1
    "$bin/llvm-strip" --strip-debug "$probe/check.o" || return 1
    test -s "$probe/check.o"
}

if ! run_probe; then
    echo "::warning::Host BPF probe failed, keeping original LLVM source build"
    exit 0
fi

grep -qx 'CONFIG_DEVEL=y' "$config"
grep -qx '# CONFIG_BPF_TOOLCHAIN_HOST is not set' "$config"
grep -qx 'CONFIG_BPF_TOOLCHAIN_BUILD_LLVM=y' "$config"
grep -qx 'CONFIG_USE_LLVM_BUILD=y' "$config"
sed -i -e 's/^# CONFIG_BPF_TOOLCHAIN_HOST is not set$/CONFIG_BPF_TOOLCHAIN_HOST=y/' \
       -e 's/^CONFIG_BPF_TOOLCHAIN_BUILD_LLVM=y$/# CONFIG_BPF_TOOLCHAIN_BUILD_LLVM is not set/' \
       -e 's/^CONFIG_USE_LLVM_BUILD=y$/CONFIG_USE_LLVM_HOST=y/' "$config"
echo 'CONFIG_BPF_TOOLCHAIN_HOST_PATH="/usr/lib/llvm-18"' >> "$config"
echo 'Selected host LLVM for eBPF only'
"$bin/clang" --version
