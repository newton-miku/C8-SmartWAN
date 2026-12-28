#!/usr/bin/env python3
"""Apply the opt-in C8 profile to a fresh SmartWAN v1.2.2-r3 source tree."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import sys


def pinned(path, digest):
    data = path.read_text(encoding="utf-8")
    if hashlib.sha256(data.encode()).hexdigest() != digest:
        raise SystemExit(f"Expected unmodified SmartWAN v1.2.2-r3 file: {path}")
    return data


def once(text, old, new):
    if text.count(old) != 1:
        raise SystemExit(f"Expected exactly one patch location: {old!r}")
    return text.replace(old, new)


def patch_model(model):
    key = 'st["enabled"] = sw__uci_bool(s, "enabled", true);'
    model = once(model, key, key + '\n\tst["c8_profile"] = sw__uci_bool(s, "c8_profile", false);')
    # Auto-discovery must not enroll the tailnet or an extra IPv6-only network.
    model = once(model, 'function sw__model_fw_nets(cursor) {',
                 'function sw__model_fw_nets(cursor, c8) {')
    model = once(model, 'let fw_nets = sw__model_fw_nets(cursor);',
                 'let fw_nets = sw__model_fw_nets(cursor, st["c8_profile"]);')
    model = once(model, 'if (length(zname) == 0 ||',
                 'if ((c8 && zname != "wan") || length(zname) == 0 ||')
    model = once(model, 'if (length(nm) == 0 || seen[nm] == true)',
                 'if ((c8 && nm != "wan" && nm != "wan2") || length(nm) == 0 || seen[nm] == true)')
    # dns.uc:sdf_write_section() populates d_<policy>_v4, not the individual
    # per-domain sets. Reuse SmartWAN's aggregate-set code for the C8 rule.
    return once(model, 'let np = {', '''let np = {
			agg_only: (m["settings"]["c8_profile"] && name == "c8_download"
			           && length(domains) > 0 && length(dst4) + length(dst6) == 0),''')


def patch_nft(nft):
    # Preserve router-originated traffic, non-LAN ingress, Tailscale table 52,
    # private routes and non-IPv4 traffic before any conntrack mark restoration.
    key = 'let protect = sw__nft_protect_lines(ctx);'
    nft = once(nft, key, r'''if (settings["c8_profile"]) {
		if (chain == "out")
			return ["return"];
		sw__push(lines, "meta nfproto != ipv4 return");
		sw__push(lines, "iifname != \"br-lan\" return");
		sw__push(lines, "meta mark & 0x00ff0000 != 0x0 return");
		sw__push(lines, "fib daddr oifname \"tailscale0\" return");
		sw__push(lines, "ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3 } return");
	}

	''' + key)
    # goto exits the calling chain on sched's return. jump would continue at
    # c8_primary and overwrite the download mark. Other profiles keep jump.
    nft = once(nft, 'sw__push(stmts, "jump sched");',
               '''let download = ctx["settings"]["c8_profile"] && p["name"] == "c8_download";
		sw__push(stmts, download ? "goto sched" : "jump sched");''')
    # Only the named C8 primary rule may fall back to active members.
    nft = once(nft, 'if (markstr == null) {', '''if (markstr == null) {
			if (ctx["router"] && ctx["settings"]["c8_profile"] && p["name"] == "c8_primary")
				return ["goto sched"];''')
    return once(nft, 'sprintf("策略 %s 的目标线路 %s %s，规则降级为 counter return（走主路由表，避免黑洞）",',
                '''sprintf((ctx["router"] && settings["c8_profile"] && p["name"] == "c8_primary")
			                          ? "策略 %s 的目标线路 %s %s，交给可用线路调度"
			                          : "策略 %s 的目标线路 %s %s，交给主路由表",''')


def prepare(root):
    files = root / "smartwan/files"
    share = files / "usr/share/smartwan"
    cfg = files / "etc/config/smartwan"
    bundler = root / "tools/bundle_ucode.py"
    pinned(bundler, "a1235762eddf9d9330bc84f27dbc31a4a6ea47a8bf5d057fbb4a3002d1024db5")
    base = pinned(cfg, "f50c0ba99024eefd0f3f0ddb06e986c95be98cacabb1db520a58988340ed1312")
    model = pinned(share / "model.uc", "d71a73518a0e8adb97e2c4a03e717d9c0ab9d571cbd1b81b381ddcbf3122cb99")
    nft = pinned(share / "nft.uc", "d34ec4fe294ebded7caf9d8cd0c59ff7a5e7aae65354662912628acc6bb11840")
    sources = [line for line in base.splitlines() if line.startswith("\tlist source ")]
    if len(sources) != 5:
        raise SystemExit("Expected the five upstream GEO data sources")
    profile = Path(__file__).with_name("profile.uci").read_text(encoding="utf-8").rstrip()
    updates = {
        cfg: profile + "\n" + "\n".join(sources) + "\n",
        share / "model.uc": patch_model(model),
        share / "nft.uc": patch_nft(nft),
    }
    for path, data in updates.items():
        path.write_bytes(data.encode("utf-8"))
    for args in ([], ["--check"]):
        subprocess.run([sys.executable, "-X", "utf8", str(bundler), *args], cwd=root, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    prepare(parser.parse_args().source.resolve())
