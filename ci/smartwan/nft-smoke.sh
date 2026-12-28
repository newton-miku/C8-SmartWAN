#!/usr/bin/env bash
# CI only. sudo --preserve-env=GITHUB_ACTIONS,RUNNER_OS unshare --net -- bash "$script" "$rulesDir"
set -euo pipefail
if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_OS:-} != Linux || $EUID != 0 ||
      ! -e /proc/1/ns/net || ! -e /proc/self/ns/net || /proc/self/ns/net -ef /proc/1/ns/net ]]; then
    echo 'Refusing to run outside an isolated GitHub Actions Linux network namespace' >&2
    exit 1
fi
cd -- "${1:?missing directory of generated nft rules}"
exec python3 -I - <<'PY'
import json, os, subprocess, time
from pathlib import Path

def run(*args, text=None):
    return subprocess.run(args, input=text, stdout=subprocess.PIPE, text=True, check=True).stdout

if [v["ifname"] for v in json.loads(run("ip", "-j", "link"))] != ["lo"] or run("nft", "list", "tables"):
    raise SystemExit("Expected an empty network namespace with only loopback")

states = ["online-online", "offline-online", "disabled-online", "online-offline", "offline-offline"]
for state in states:
    for kind in ("full", "update"):
        path = f"{kind}-{state}.nft"
        run("nft", "-c", "-f", path)
        run("nft", "-f", path)
    run("nft", "delete", "table", "inet", "smartwan")

run("nft", "-f", "full-online-online.nft")
run("nft", "add", "element", "inet", "smartwan", "d_c8_download_v4", "{ 203.0.113.42 }")
pool = Path("full-online-online.nft").read_text().split("chain pool_0 {", 1)[1].split("}", 1)[0]
telecom, mobile = 0x10000000, 0x11000000
equal = pool.count(hex(telecom)) == pool.count(hex(mobile)) > 0

# Conntrack runs at -200, SmartWAN at -145. Seed unrelated low bits first,
# then count only exact pairs of packet and conntrack marks. No forwarding.
rules = """
table inet c8probe {
    chain seed {
        type filter hook prerouting priority -160; policy accept;
        ip daddr 203.0.113.42 ct state new ct mark set 0x5a5a5
    }
    chain observe {
        type filter hook prerouting priority -140; policy accept;
        meta nfproto != ipv4 return
        iifname != "br-lan" return
        ip daddr != 203.0.113.42 return
"""
for proto in ("udp", "tcp"):
    for mark in (0, telecom, mobile):
        rules += (f'        meta l4proto {proto} meta mark {mark:#x} ct mark {mark | 0x5a5a5:#x} '
                  f'counter drop comment "{proto}-{mark:#x}"\n')
run("nft", "-f", "-", text=rules + '        counter drop comment "bad"\n    }\n}\n')

def counts():
    table = json.loads(run("nft", "-j", "list", "chain", "inet", "c8probe", "observe"))
    return {rule["comment"]: expr["counter"]["packets"] for obj in table["nftables"]
            if (rule := obj.get("rule")) for expr in rule["expr"] if "counter" in expr}

# This child owns a second, anonymous namespace. Closing stdin terminates
# the child and releases the veth pair. No mounts or named namespaces.
client = """
import errno, socket, sys
print('ready')
for step, _ in enumerate(sys.stdin):
    for i in range(65):
        kind = socket.SOCK_DGRAM if i == 0 else socket.SOCK_STREAM
        with socket.socket(socket.AF_INET, kind) as sock:
            sock.bind(('192.0.2.2', 20000 + 100 * step + i))
            if i == 0:
                sock.sendto(b'game', ('203.0.113.42', 3074))
            else:
                sock.setblocking(False)
                assert sock.connect_ex(('203.0.113.42', 443)) == errno.EINPROGRESS
    print('sent')
"""
with subprocess.Popen(["unshare", "--net", "--", "python3", "-I", "-u", "-c", client],
                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as peer:
    assert peer.stdout.readline().strip() == "ready"
    net = f"/proc/{peer.pid}/ns/net"
    if any(os.path.samefile(net, f"/proc/{pid}/ns/net") for pid in ("self", "1")):
        raise SystemExit("Client namespace is not isolated")
    run("ip", "link", "add", "br-lan", "address", "02:00:00:00:00:01",
        "type", "veth", "peer", "name", "client0", "netns", str(peer.pid))
    run("ip", "addr", "add", "192.0.2.1/24", "dev", "br-lan")
    run("ip", "link", "set", "br-lan", "up")
    run("ip", "route", "add", "203.0.113.42/32", "dev", "br-lan")
    for cmd in ("addr add 192.0.2.2/24 dev client0", "link set client0 up",
                "neigh add 192.0.2.1 lladdr 02:00:00:00:00:01 nud permanent dev client0",
                "route add 203.0.113.42/32 via 192.0.2.1"):
        run("nsenter", "--net=" + net, "--", "ip", *cmd.split())
    for step, state in enumerate(states + [states[0]]):
        if step:
            run("nft", "-f", f"update-{state}.nft")
        before = counts()
        print("send", file=peer.stdin, flush=True)
        assert peer.stdout.readline().strip() == "sent"
        for _ in range(30):
            delta = {k: n - before[k] for k, n in counts().items()}
            if sum(delta.values()) >= 65:
                break
            time.sleep(0.05)
        print(state, delta, flush=True)
        primary = telecom if state.startswith("online-") else mobile if state.endswith("-online") else 0
        assert delta["bad"] == 0 and delta[f"udp-{primary:#x}"] == 1 and sum(delta.values()) == 65
        if state == "online-online":
            a, b = delta[f"tcp-{telecom:#x}"], delta[f"tcp-{mobile:#x}"]
            assert a + b == 64 and (not equal or min(a, b) > 0)
        else:
            assert delta[f"tcp-{primary:#x}"] == 64
PY
