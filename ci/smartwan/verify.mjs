// Exercise the JS-compatible, pure ucode functions in a prepared source tree.
// No router, UCI, or nft invocation. OS-dependent helpers are test doubles.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';
import vm from 'node:vm';

const files = join(process.argv[2], 'smartwan/files');
const read = path => readFileSync(join(files, path), 'utf8').replaceAll('\r\n', '\n');
const config = {};
let section;
for (const line of read('etc/config/smartwan').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const [, op, key, val] = line.trim().match(/^(config|list|option) (\w+) '([^']*)'$/);
    if (op === 'config') section = config[val] = {name: val, section: key};
    else if (op === 'option') section[key] = val;
    else (section[key] ??= []).push(val);
}
const s = config.settings;
assert.equal(s.enabled, '0');
assert.equal(s.ipv6, '0');
assert.equal(s.c8_profile, '1');
assert.equal(s.dns_mode, 'off');
assert.equal(s.proxy_line, 'none');
assert.equal(s.proxy_line6, 'none');
assert.equal(s.proxy_follow_policy, '0');
assert.equal(config.openbox.enabled, '0');
assert.equal(s.openbox_detach_iface, '0');
assert.equal(+s.mark_mask & 0xff0000, 0);
assert.equal(config.geo.source.length, 5);
const lib = vm.createContext({
    type: v => Array.isArray(v) ? 'array' : v == null ? 'null' : typeof v,
    length: v => v.length, int: v => Math.trunc(+v), sprintf: format, shf_is_num: Number.isFinite,
    substr: (s, i, n) => s.slice(i, i + n),
    sw__push: (a, v) => a.push(v), sw__join: (a, sep) => a.join(sep),
    sw__obj: v => v || {}, sw__trim: v => v.trim(), sw__lc: v => v.toLowerCase(),
    sw_bool: v => v === '1' || v === true, sw_hexstr: v => '0x' + v.toString(16),
    sw__cs_name: Object.fromEntries([...config.c8_download.name].map(c => [c, true])),
    sw__nft_comment_prefix: 'sw_p_', sw__model_devname: v => v,
    sw__parse_ports_ex: () => ({ok: true, literal: null}),
    sw_validate_domain: v => /^[a-z\d.-]+$/.test(v), sw_model_openbox_policies: () => [],
    sw__status_find: (state, name) => state[name], sw__nft_log_once() {}, sw__nft_warn_once() {},
    sw_logx() {}, sw__uci_new_cursor: () => null, sw__sec_obj: (_, v) => v,
    sw__uci_str: (obj, key) => obj[key], split: (v, sep) => v.split(sep),
});
for (const [file, names] of Object.entries({
    common: 'sw__state_of',
    health: 'shf_verdict',
    model: 'sw__model_fw_nets sw_model_effective sw_model_policy_targets sw__model_resolve_target sw__sort_by_priority sw_model_geo_split',
    nft: 'sw__nft_setbase sw__nft_devset sw__nft_mask_expr sw__nft_comment sw__nft_target_stmts sw__nft_policy_lines sw__nft_protect_lines sw__nft_chain_lines sw__nft_sched_lines sw__nft_weight_lines sw__nft_weight_plan sw__nft_gcd sw__nft_map_literal',
})) {
    const body = read('usr/share/smartwan/' + file + '.uc');
    for (const name of names.split(' ')) {
        const def = body.match(new RegExp('^function ' + name + '\\([^]*?^\\}', 'm'));
        assert.ok(def, name);
        vm.runInContext(def[0], lib, {filename: file + '.uc'});
    }
}
const cursor = {foreach(pkg, type, cb) {
    cb({name: 'tailscale', network: ['tailscale0']});
    cb({name: 'wan', network: ['wan2', 'wan', 'wan6']});
}};
assert.deepEqual([...lib.sw__model_fw_nets(cursor, true)], ['wan2', 'wan']);
const ifaces = Object.values(config).filter(v => v.section === 'interface');
for (const [i, line] of ifaces.entries()) {
    line.mark = +s.mark + i * 0x1000;
    assert.equal(line.mark & +s.mark_mask, line.mark);
    assert.equal(line.track.length, 3);
    assert.equal(line.quality_check, '1');
    const verdict = loss => lib.shf_verdict(line, {ok_count: 3, loss, rtt_avg: 40}).verdict;
    for (const key of ['loss_fail', 'loss_recover', 'weight'])
        assert.match(line[key], /^\d+$/, `${line.name}: invalid ${key}`);
    const high = +line.loss_fail, low = +line.loss_recover;
    assert.ok(high < 100 && low < high, 'Expected 0 <= loss_recover < loss_fail < 100');
    assert.ok(+line.weight >= 1 && +line.weight <= 100, 'Expected weight between 1 and 100');
    assert.equal(verdict(high + 1), 'fail');
    assert.equal(verdict(high), 'hold');
    assert.equal(verdict(low), 'success');
}
assert.deepEqual(ifaces.map(iface => iface.name), ['wan2', 'wan']);
assert.ok(Array.isArray(config.c8_download.dst_domain) && config.c8_download.dst_domain.length > 0);
for (const value of config.c8_download.dst_domain)
    assert.ok(value.length <= 253 && value.includes('.') && !/^[\d.]+$/.test(value) && value.split('.').every(
        label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)), 'Invalid domain');
const m = {
    ...config, settings: {...s, enabled: true, c8_profile: true}, ifaces, byName: config,
    policies: Object.values(config).filter(v => v.section === 'policy'),
};
const ctx = {
    settings: m.settings, router: s.mode === 'router', mode: m.balance.mode,
    default_balance: s.default_target === 'balance', balance_enabled: lib.sw_bool(m.balance.enabled),
    policies: lib.sw_model_policy_targets(m), maskstr: s.mark_mask, opts: {},
    ipv6: false, reserved_marks: [], fakeip: [], respect_foreign_mark: true,
};
for (const [a, b] of [
    ['online', 'online'],
    ['offline', 'online'],
    ['disabled', 'online'],
    ['online', 'offline'],
    ['offline', 'offline'],
]) {
    ctx.eff = lib.sw_model_effective(m, {wan2: {state: a}, wan: {state: b}});
    const pre = lib.sw__nft_chain_lines(ctx, 'pre');
    const download = pre.findIndex(r => r.includes('sw_p_c8_download'));
    const primary = pre.findIndex(r => r.includes('sw_p_c8_primary'));
    assert.ok(download >= 0 && primary > download);
    assert.match(pre[download], /@d_c8_download_v4 meta l4proto tcp .*goto sched/);
    assert.match(pre[primary], a === 'online' ? /meta mark set 0x1000000 / : /goto sched/);
    const rules = lib.sw__nft_sched_lines(ctx).join('\n');
    // A single healthy line with weight > 1 can still produce a multi-slot map.
    const active = ifaces.filter((_, i) => [a, b][i] === 'online');
    const plan = lib.sw__nft_weight_plan(active);
    const marks = active.flatMap((line, i) => Array(plan.counts[i]).fill(lib.sw_hexstr(line.mark)));
    const slots = marks.map((mark, i) => `${i} : ${mark}`).join(', ');
    const target = plan.mod === 1 ? marks[0] : `numgen random mod ${plan.mod} map { ${slots} }`;
    assert.equal(rules, active.length
        ? `meta nfproto ipv4 meta mark set ${target} ct mark set meta mark return` : 'return');
    assert.equal(lib.sw__nft_chain_lines(ctx, 'out').join('\n'), 'return');
    assert.match(pre.join('\n'), /iifname != "br-lan" return[^]*tailscale0[^]*meta mark set ct mark/);
}
ctx.settings.c8_profile = false;
assert.equal(lib.sw__nft_target_stmts(ctx, ctx.policies[0], 'v4', null)[0], 'jump sched');
assert.equal(lib.sw__nft_target_stmts(ctx, ctx.policies[1], 'v4', null)[0], 'return');
console.log('SmartWAN C8 offline checks passed (5 link states, thresholds, DNS set, guards, opt-out)');
