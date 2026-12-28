// Exercise the JS-compatible, pure ucode functions in a prepared source tree.
// No router, UCI, or nft invocation. OS-dependent helpers are test doubles.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIPv6 } from 'node:net';
import { join } from 'node:path';
import { format } from 'node:util';
import vm from 'node:vm';

const files = join(process.argv[2], 'smartwan/files');
const outputDir = process.argv[3];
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
assert.equal(s.mark, '0x10000000');
assert.equal(s.mark_mask, '0x1f000000');
assert.equal(+s.mark_mask & 0xffffff, 0);
assert.equal(s.respect_foreign_mark, '1');
assert.equal(config.geo.source.length, 5);
const chars = str => Object.fromEntries([...str].map(c => [c, true]));
const alnum = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const lib = vm.createContext({
    type: v => Array.isArray(v) ? 'array' : v == null ? 'null' : Number.isInteger(v) ? 'int'
        : typeof v === 'boolean' ? 'bool' : typeof v,
    length: v => v.length, int: v => Math.trunc(+v), sprintf: format, shf_is_num: Number.isFinite,
    time: () => 0, sw_mono: () => 0, shf_notify() {},
    substr: (s, i, n) => s.slice(i, n == null ? undefined : i + n),
    sw__push: (a, v) => a.push(v), sw__join: (a, sep) => a.join(sep),
    sw__obj: v => v || {}, sw__trim: v => v.trim(), sw__lc: v => v.toLowerCase(),
    sw_bool: v => v === '1' || v === true, sw_hexstr: v => '0x' + v.toString(16),
    sw__cs_name: chars(alnum + '_'), sw__cs_digit: chars('0123456789'), sw__cs_alnum: chars(alnum),
    sw__index_of: (s, sep) => s.indexOf(sep), sw__split: (s, sep) => s.split(sep),
    sw__norm_v6: v => isIPv6(v) ? v : null,
    sw__model_max_ifaces: 16, sw__model_op_values: ['telecom', 'unicom', 'mobile', 'cernet', 'other'],
    sw__nft_comment_prefix: 'sw_p_', sw__model_devname: v => v,
    sw__parse_ports_ex: () => ({ok: true, literal: null}),
    lc: v => v.toLowerCase(), match: (v, pattern) => v.match(pattern),
    sort: values => [...values].sort(), join: (sep, values) => values.join(sep),
    SDF_SECTION_PREFIX: 'smartwan_', SDF_TABLE: 'smartwan', SDF_FAMILY: 'inet',
    sw__status_find: (state, name) => state[name], sw__nft_log_once() {}, sw__nft_warn_once() {},
    sw_logx() {}, sw__uci_new_cursor: () => null, sw__sec_obj: (_, v) => v,
    sw__sec_name: o => o.name, sw__errstr: e => { throw e; },
    sw__uci_sec: (cursor, name) => cursor[name],
    split: (v, sep) => v.split(sep), trim: v => v.trim(), sw_hex: Number,
    sw__nft_member_devs: () => [], sw__nft_file_exists: () => false, sw__nft_data_dir: '',
    sw__nft_isp_ops: ['telecom', 'unicom', 'mobile', 'cernet'],
    sw__nft_prio_self_first: '-190', sw__nft_prio_after_proxy: '-145',
});
for (const [file, names] of Object.entries({
    common: 'sw__state_of sw__parse_cidr sw__norm_v4 sw__is_digits sw__all_in sw__contains sw_validate_domain',
    dns: 'sdf_set_base sdf_section_name sdf_desired sdf_desired_sig sdf_self_owns_sets sds_conf sdf_int_or',
    health: 'shf_verdict shf_apply_round shf_phase_public shf_ext_state shf_interval',
    model: 'sw__uci_str sw__uci_int sw__uci_bool sw__uci_list sw__model_settings sw__model_ifaces sw__model_balance ' +
        'sw__model_and sw__model_or sw__model_mask_auto sw__model_mask_ok sw__model_mark_is_line sw__model_mask_covers ' +
        'sw__model_op_known sw__model_fw_nets sw_model_effective sw_model_policy_targets sw__model_resolve_target ' +
        'sw__sort_by_priority sw_model_geo_split sw_model_openbox_policies sw__model_policies sw__model_family_norm',
    nft: 'sw__nft_setbase sw__nft_addrset sw__nft_devset sw__nft_mask_expr sw__nft_comment sw__nft_target_stmts sw__nft_policy_lines ' +
        'sw__nft_protect_lines sw__nft_chain_lines sw__nft_sched_lines sw__nft_weight_lines sw__nft_weight_plan ' +
        'sw__nft_gcd sw__nft_map_literal sw__nft_build_ctx sw__nft_op_priority sw__nft_chain_prio sw__nft_dns_guard ' +
        'sw__nft_sets sw__nft_include_lines sw__nft_generate sw__nft_generate_sched sw__nft_domain_suffix ' +
        'sw__nft_save sw__nft_save_lines sw__nft_pool_lines sw__nft_schedulers ' +
        'sw__nft_failover_lines sw__nft_failover_comment',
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
for (const line of ifaces) {
    assert.deepEqual(line.track, ['223.5.5.5', '119.29.29.29', '180.76.76.76']);
    assert.equal(line.quality_check, '1');
    assert.equal(line.flush_conntrack, '0');
    assert.equal(line.reliability, '2');
    const verdict = (loss, ok_count = 3) => lib.shf_verdict(line, {ok_count, loss, rtt_avg: 40}).verdict;
    for (const key of ['loss_fail', 'loss_recover', 'weight'])
        assert.match(line[key], /^\d+$/, `${line.name}: invalid ${key}`);
    const high = +line.loss_fail, low = +line.loss_recover;
    assert.ok(high < 100 && low < high, 'Expected 0 <= loss_recover < loss_fail < 100');
    assert.ok(+line.weight >= 1 && +line.weight <= 100, 'Expected weight between 1 and 100');
    assert.equal(verdict(high + 1), 'fail');
    assert.equal(verdict(high), 'hold');
    assert.equal(verdict(low), 'success');
    assert.equal(verdict(0, 1), 'fail');
}
assert.deepEqual(ifaces.map(iface => iface.name), ['wan2', 'wan']);
assert.ok(Array.isArray(config.c8_download.dst_domain) && config.c8_download.dst_domain.length > 0);
for (const value of config.c8_download.dst_domain)
    assert.ok(value.length <= 253 && value.includes('.') && !/^[\d.]+$/.test(value) && value.split('.').every(
        label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)), 'Invalid domain');
const defaults = [config.c8_download, config.c8_primary];
assert.deepEqual(Object.values(config).filter(v => v.section === 'policy'), defaults);
assert.deepEqual(config.c8_download.proto, ['tcp']);
assert.deepEqual(config.balance.members, ['wan2', 'wan']);
for (const [i, policy] of defaults.entries()) {
    assert.equal(policy.enabled, '1');
    assert.equal(policy.target, 'balance');
    assert.deepEqual(policy.members, ['wan2', 'wan']);
    assert.equal(policy.pool_mode, i ? 'failover' : 'weighted');
    assert.equal(policy.offline_action, 'main');
    assert.equal(policy.family, 'ipv4');
    assert.deepEqual(policy.src_iface, ['br-lan']);
}
const telecom = '0x10000000', mobile = '0x11000000';
const online = ['online', 'online'];

// Use the production UCI policy reader and context builder so missing fields,
// sorting errors and unregistered pool chains fail before firmware compilation.
function context(states = online, policies = defaults, lines = ifaces, options = {}) {
    const m = {settings: {}, balance: {}, geo: config.geo, openbox: config.openbox, ifaces: [], byName: {}};
    const uci = {
        settings: {...s, enabled: '1', ...options.settings},
        balance: {...config.balance, ...options.balance},
        foreach(pkg, type, cb) {
            if (pkg === 'firewall') return;
            assert.equal(pkg, 'smartwan');
            ({interface: lines, policy: policies})[type].forEach(cb);
        },
    };
    lib.sw__model_settings(m, uci);
    lib.sw__model_ifaces(m, uci);
    lib.sw__model_balance(m, uci);
    lib.sw__model_policies(m, uci);
    const status = {wan2: {state: states[0]}, wan: {state: states[1]}};
    return lib.sw__nft_build_ctx(m, status, options.nft || {});
}

function checkPool(ctx, i, expected) {
    const p = ctx.policies[i];
    assert.equal(p.pool_chain, 'pool_' + i);
    assert.equal(lib.sw__nft_target_stmts(ctx, p, 'v4', null)[0], 'goto ' + p.pool_chain);
    const rule = lib.sw__nft_pool_lines(ctx, p).join('\n');
    if (typeof expected === 'string') {
        assert.equal(rule, expected);
        return;
    }
    assert.match(rule, /meta mark set .*goto save_mark/);
    assert.doesNotMatch(rule, /ct mark set|jump sched/);
    const mapped = [...rule.matchAll(/(\d+) : (0x[0-9a-f]+)/g)];
    if (mapped.length) {
        assert.ok(rule.includes('numgen random mod ' + mapped.length + ' map '));
        assert.deepEqual(mapped.map(m => +m[1]), mapped.map((_, n) => n));
        // With a single link the map may repeat that link's mark for each unit of weight.
        assert.deepEqual(mapped.map(m => m[2]), expected.length === 1
            ? Array(mapped.length).fill(expected[0]) : expected);
    } else {
        assert.ok(expected.length && expected.every(mark => mark === expected[0]));
        assert.ok(rule.includes('meta mark set ' + expected[0] + ' goto save_mark'));
    }
}

function checkRules(ctx) {
    const pre = lib.sw__nft_chain_lines(ctx, 'pre');
    const [download, primary] = ctx.policies;
    const first = pre.findIndex(r => r.includes('sw_p_' + download.name));
    const second = pre.findIndex(r => r.includes('sw_p_' + primary.name));
    assert.equal(download.pool_chain, 'pool_0');
    assert.equal(primary.pool_chain, 'pool_1');
    assert.ok(first >= 0 && first < second);
    assert.ok(pre[first].includes('@d_' + download.name + '_v4 meta l4proto tcp '));
    assert.match(pre[first], /goto pool_0\b/);
    assert.match(pre[second], /^meta nfproto ipv4 iifname \{ "br-lan" \} counter goto pool_1\b/);
    assert.equal(lib.sw__nft_chain_lines(ctx, 'out').join('\n'), 'return');

    const restore = pre.findIndex(r => /meta mark set \(?ct mark (?:and|&) 0x1f000000/.test(r));
    assert.ok(restore >= 0 && restore < first, 'Restore only the SmartWAN field before policy matching');
    const guards = pre.slice(0, restore).join('\n');
    for (const guard of ['meta nfproto != ipv4 return', 'iifname != "br-lan" return',
        'fib daddr oifname "tailscale0" return', '100.64.0.0/10', '192.168.0.0/16',
        '10.0.0.0/8', '172.16.0.0/12', 'ip daddr 198.18.0.0/15 return', 'fib daddr type local return'])
        assert.ok(guards.includes(guard), guard);
    assert.match(guards + '\n' + pre[restore], /meta mark (?:!= 0x0 return|(?:== )?0x0 )/);
    assert.deepEqual([...lib.sw__nft_save_lines(ctx)], [telecom, mobile].map(mark =>
        `meta mark ${mark} ct mark set (ct mark & 0xe0ffffff) | ${mark} return`));
    assert.equal(lib.sw__nft_save(ctx), 'goto save_mark');

    const full = lib.sw__nft_generate(ctx);
    const update = lib.sw__nft_generate_sched(ctx);
    assert.doesNotMatch(full, /ct mark set meta mark|meta mark set ct mark return/);
    assert.ok(full.includes('set d_' + download.name + '_v4 {'));
    const sets = [...lib.sw__nft_sets(ctx)].map(set => set.name);
    assert.deepEqual(sets.filter(name => name.endsWith('_v4')), ['d_' + download.name + '_v4']);
    assert.ok(sets.every(name => ['d_' + download.name + '_v4', 'd_' + download.name + '_v6'].includes(name)));
    const desired = lib.sdf_desired(ctx.m);
    const domains = [...new Set(config.c8_download.dst_domain)].sort();
    assert.equal(lib.sdf_desired_sig(ctx.m, desired, ctx.ipv6),
        `smartwan_d_${download.name}|table=smartwan|family=inet|name=d_${download.name}_v4|domain=${domains.join(',')}`);
    assert.ok(full.includes('chain save_mark {'));
    assert.doesNotMatch(update, /(?:flush|add) (?:table|set)|flush chain inet smartwan (?:pre|out|save_mark)/);
    for (const p of [download, primary]) {
        const name = p.pool_chain;
        assert.ok(full.includes('chain ' + name + ' {'));
        assert.ok(update.includes('flush chain inet smartwan ' + name));
        for (const line of lib.sw__nft_pool_lines(ctx, p))
            assert.ok(update.includes('add rule inet smartwan ' + name + ' ' + line));
    }
    return {full, update};
}

const manual = context();
manual.m.override = 'wan';
checkPool(manual, 0, [mobile]);
checkPool(manual, 1, [mobile]);
const restricted = context(online, [{...defaults[0], members: ['wan2']}]);
restricted.m.override = 'wan';
checkPool(restricted, 0, [telecom]);

const snapshots = new Map();
for (const states of [online, ['offline','online'], ['disabled','online'], ['online','offline'], ['offline','offline']]) {
    const ctx = context(states);
    assert.equal(ctx.settings.mark_step, 0x01000000);
    assert.equal(ctx.settings.mark_mask, +s.mark_mask);
    assert.deepEqual(ctx.m.ifaces.map(f => lib.sw_hexstr(f.mark)), [telecom, mobile]);
    assert.ok(ctx.m.ifaces.every(f => f.track.length === 3 && f.quality_check));
    const active = ctx.m.ifaces.filter((_, i) => states[i] === 'online');
    const plan = lib.sw__nft_weight_plan(active);
    const marks = active.flatMap((line, i) => Array(plan.counts[i]).fill(lib.sw_hexstr(line.mark)));
    snapshots.set(states.join('-'), checkRules(ctx));
    checkPool(ctx, 0, marks.length ? marks : 'return');
    checkPool(ctx, 1, marks.length ? [marks[0]] : 'return');
}

// Verify the public health state and the selected line together. A hold
// breaks consecutive failures and also breaks consecutive recovery rounds.
const rec = {...context().m.ifaces[0], phase: 'online', routed: true, managed: true};
rec.max = rec.score = rec.up + rec.down;
assert.equal(rec.down, 3);
assert.equal(rec.up, 3);
const bad = rec.loss_fail + 1, hold = rec.loss_fail, good = rec.loss_recover;
for (const [loss, expected] of [
    [bad, 'degraded'], [bad, 'degraded'], [hold, 'degraded'],
    [bad, 'degraded'], [bad, 'degraded'], [bad, 'offline'],
    [good, 'offline'], [good, 'offline'], [hold, 'offline'],
    [good, 'offline'], [good, 'offline'], [good, 'online'],
]) {
    const state = lib.shf_apply_round(rec, {ok_count: 3, loss, rtt_avg: 40});
    assert.equal(state, expected);
    checkPool(context([state, 'online']), 1, [state === 'offline' ? mobile : telecom]);
}

// Literal addresses and dnsmasq's aggregate nftset are independent ways of
// matching the same policy. IPv6 literals must not suppress IPv4 domains.
for (const dst_ip of [['203.0.113.0/24'], ['2001:db8::1'], ['203.0.113.0/24', '2001:db8::1']]) {
    const ctx = context(online, [{...defaults[0], name: 'mixed', dst_ip, family: 'both'}]);
    const rules = lib.sw__nft_policy_lines(ctx, ctx.policies[0], 'pre');
    const v4 = dst_ip.includes('203.0.113.0/24');
    assert.equal(ctx.policies[0].family, 'ipv4');
    assert.equal(rules.length, v4 ? 2 : 1);
    assert.equal(rules.filter(l => l.includes('ip daddr @d_mixed_v4')).length, 1);
    assert.equal(rules.filter(l => l.includes('ip daddr { 203.0.113.0/24 }')).length, v4 ? 1 : 0);
    for (const rule of rules) {
        assert.equal(rule.match(/ip daddr/g)?.length, 1);
        assert.match(rule, /meta nfproto ipv4 .*meta l4proto tcp .*goto pool_0\b/);
        assert.doesNotMatch(rule, /ip6 daddr|2001:db8/);
    }
}

// Changing names or the order of policy sections must not change dispatch.
const renamed = [{...defaults[1], name: 'games'}, {...defaults[0], name: 'bulk'}];
checkRules(context(online, renamed));
// Repeated names and two domains sharing the first 30 characters must not
// result in conflicting individual nft set names in C8 mode.
const prefix = 'download-with-the-same-long-prefix';
const overlap = {...defaults[0], dst_domain: [prefix + '.net', prefix + '.net', prefix + '.org']};
const merged = context(online, [overlap]);
assert.deepEqual([...lib.sdf_desired(merged.m)[0].domains], [prefix + '.net', prefix + '.org']);
assert.equal(lib.sw__nft_sets(merged).filter(set => set.name.endsWith('_v4')).length, 1);
const v6only = context(online, defaults, [{...ifaces[0], track: ['2001:db8::1']}, ifaces[1]]);
assert.equal(v6only.m.ifaces[0].enabled, false);
checkPool(v6only, 1, [mobile]);
const reverse = {...defaults[1], members: ['wan', 'wan2']};
checkPool(context(online, [reverse]), 0, [mobile]);
checkPool(context(['online','offline'], [reverse]), 0, [telecom]);
const standby = [ifaces[0], {...ifaces[1], standby: '1'}];
checkPool(context(online, defaults, standby), 0, [telecom]);
checkPool(context(['offline','online'], defaults, standby), 0, [mobile]);
// A pool containing only a standby can use it even when the global scheduler
// has an active primary. Neither pool can silently borrow the other's WAN.
const globalPrimary = {balance: {members: ['wan2']}};
const localBackup = {...defaults[0], members: ['wan', 'wan', 'missing']};
const scoped = context(online, [localBackup], standby, globalPrimary);
assert.deepEqual([...scoped.eff.scheduled], ['wan2']);
assert.deepEqual([...scoped.policies[0].members], ['wan']);
checkPool(scoped, 0, [mobile]);
assert.doesNotMatch(lib.sw__nft_sched_lines(scoped).join('\n'), /0x11000000/);
checkPool(context(['online','offline'], [localBackup], standby, globalPrimary), 0, 'return');
checkPool(context(['offline','online'], [localBackup], standby, globalPrimary), 0, [mobile]);
for (const policy of defaults) {
    const block = {...policy, offline_action: 'block'};
    checkPool(context(['offline','offline'], [block]), 0, 'drop');
    checkPool(context(['offline','online'], [{...block, members: ['wan2']}]), 0, 'drop');
    for (const disabled of [{enabled: '0'}, {family: 'ipv6'}]) {
        const lines = [ifaces[0], {...ifaces[1], ...disabled}];
        const ctx = context(online, [{...block, members: ['wan', 'missing']}], lines);
        assert.deepEqual([...ctx.policies[0].members], []);
        checkPool(ctx, 0, 'drop');
    }
    for (const options of [{settings: {enabled: '0'}}, {balance: {enabled: '0'}}])
        checkPool(context(online, [block], ifaces, options), 0, 'return');
}
for (const weights of [[3,1], [75,25]]) {
    const lines = ifaces.map((l, i) => ({...l, weight: weights[i]}));
    checkPool(context(online, defaults, lines), 0, [telecom, telecom, telecom, mobile]);
}

// An explicit main target must finish the policy. A main default disables
// only the global fallback, leaving valid explicit pools reachable.
const direct = {...defaults[0], target: 'main'};
const main = context(online, [direct, defaults[1]], ifaces, {settings: {default_target: 'main'}});
assert.equal(lib.sw__nft_sched_lines(main).join('\n'), 'return');
assert.deepEqual([...lib.sw__nft_target_stmts(main, main.policies[0], 'v4', null)], ['return']);
assert.doesNotMatch(lib.sw__nft_generate(main), /\bpool_0\b/);
checkPool(main, 1, [telecom]);
const old = context(online, defaults, ifaces, {
    settings: {mark: '0x1000000', mark_mask: '0x1f000', ipv6: '1', respect_foreign_mark: '0'},
    nft: {ops: 'amp'},
});
assert.equal(old.ipv6, false);
assert.equal(old.respect_foreign_mark, true);
checkRules(old);

// Without members, use the global scheduler. An unavailable explicit WAN
// retains upstream's main-table fallback, regardless of the policy's name.
const plain = {...defaults[1]};
delete plain.members;
const generic = {settings: {c8_profile: '0', mark: '0x10000', mark_mask: '0x1f000'}};
const upstream = context(online, defaults, ifaces, generic);
assert.deepEqual(upstream.m.ifaces.map(f => f.mark), [0x10000, 0x11000]);
assert.doesNotMatch(lib.sw__nft_generate(upstream), /pool_\d+|save_mark/);
for (const options of [{}, generic]) {
    const ctx = context(online, [plain], ifaces, options);
    assert.equal(lib.sw__nft_target_stmts(ctx, ctx.policies[0], 'v4', null)[0], 'goto sched');
    const fixed = context(['offline','online'], [{...plain, target: 'wan2'}], ifaces, options);
    const rules = lib.sw__nft_policy_lines(fixed, fixed.policies[0], 'pre');
    assert.equal(rules.length, 1);
    assert.match(rules[0], /counter return comment/);
    assert.doesNotMatch(rules[0], /mark set|goto|drop/);
    const inline = context(online, defaults, ifaces, {settings: {...options.settings, mode: 'failover'}});
    assert.doesNotMatch(lib.sw__nft_generate(inline), /return return|goto save_mark return|\bpool_\d+\b/);
}
if (outputDir) {
    mkdirSync(outputDir, {recursive: true});
    writeFileSync(join(outputDir, 'fixture.json'), JSON.stringify(config));
    for (const [state, rules] of snapshots)
        for (const [type, text] of Object.entries(rules))
            writeFileSync(join(outputDir, type + '-' + state + '.nft'), text);
}
console.log('SmartWAN C8 offline checks passed (5 link states, health hysteresis, pools, fallback, weights, DNS/IP, mark isolation)');
