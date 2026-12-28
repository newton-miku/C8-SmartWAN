// SPDX-License-Identifier: GPL-2.0-or-later
// node txn.mjs <prepared source>. All OS operations are test doubles.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const base = join(process.argv[2] || '.', 'smartwan/files/usr/share/smartwan');
const policy = (name, domain, family='ipv4') => ({ name, domain, family });
const config = () => ({
    settings: { enabled: true, ipv6: false, c8_profile: true, dns: {mode:'off'} },
    policies: [
        policy('a', ['edge.example','dl.example']),
        policy('b', ['cache.example']),
    ],
});
const text = 'table inet smartwan {\n set d_a_v4 {\n }\n set d_a_v6 {\n }\n set d_b_v4 {\n }\n set d_b_v6 {\n }\n set d_a_per_domain_v4 {\n }\n chain pre {\n }\n}';
const plain = v => JSON.parse(JSON.stringify(v));
const events = [];
const oldText = text.replace('chain pre {','chain pre {\n counter packets 2 bytes 128');
const oldState = {settings:{rule_priority:1100},ifaces:{old:{name:'old',table:105,c8_profile:true}}};
const candidate = {name:'candidate',table:100,c8_profile:true};
let next, mode, initial, state, live, disk, staged, rollback, replay;
const h = vm.createContext({
    type: v => Array.isArray(v) ? 'array' : v == null ? 'null' :
        typeof v === 'boolean' ? 'bool' : typeof v === 'number' ? 'int' : typeof v,
    int: Math.trunc, length: v => v.length,
    substr: (s,i,n) => s.substr(i,n), match: (s,r) => s.match(r),
    join: (sep,a) => a.join(sep), sort: a => a.sort(), sprintf: s => s,
    sw__trim: s => s.trim(), sw__lc: s => s.toLowerCase(), sw__index_of: (s,t) => s.indexOf(t),
    sw__join: (a,s) => a.join(s),
    sw__split: (s,sep) => s.split(sep), sw__keys: Object.keys, sw__push: (a,v) => a.push(v),
    sw_model_policy_targets: m => m.policies,
    sw__nft_dns_snapshot(names) {
        events.push('read:' + names.join(','));
        if (mode === 'readfail') throw new Error('unavailable');
        return Object.fromEntries(Array.from(names, n => [n,['192.0.2.1']]));
    },
    sw__nft_dns_restore(snap) {
        events.push('restore:' + Object.keys(snap).join(','));
        return mode === 'restorefail' ? 0 : Object.keys(snap).length;
    },
    sw__txn_generate: () => ({warnings:[], prepared: text, source:mode === 'stale' ? 'file:rules' : 'generated'}),
    sw__txn_ruleset_path: () => 'rules', sw__txn_pending_path: () => 'pending',
    sw__txn_route_extras: () => [],
    sw_route_cleanup() { events.push('legacy-cleanup'); return {errors:[]}; },
    sw__fs_read: () => disk,
    sw__fs_write(path,value) {
        if (path==='pending') staged=value;
        if (path==='pending.rb') { rollback=value; return mode!=='undo-write-fail'; }
        return true;
    },
    sw__fs_rename(path,dest) {
        if (path!=='pending'||dest!=='rules') throw new Error('bad publish');
        if (mode==='publish-fail') return false;
        if (mode==='publish-throw') throw new Error('write failed');
        disk=staged;
        return true;
    },
    sw_read_json: () => plain(state),
    sw_state_dir: () => 'state', sw__sh_quote: s => s, sw_logx() {}, sw__nft_announce_last() {},
    sw__exec_quiet(cmd) {
        if (cmd==='nft -f pending.rb') {
            events.push('rollback-rules');
            if (mode==='undo-nft-fail') return false;
            live=rollback.replace(/^delete table inet smartwan\n/,'');
        }
        return true;
    },
    sw_run(cmd) {
        if (cmd==='nft list tables')
            return {code:mode==='table-query-fail'||(mode==='undo-query-fail' && replay)?1:0,
                out:'table inet fw4\n'+(live?'table inet smartwan\n':'')};
        if (cmd==='nft list table inet smartwan')
            return {code:live && mode!=='read-table-fail'?0:1,out:mode==='invalid-table'?'malformed':live};
        if (cmd === 'nft -c -f pending') return mode==='no-check' ? null : {code:0};
        if (cmd === (next.settings.c8_profile?'nft -f pending':'nft -f rules')) {
            events.push('apply');
            if (mode==='apply-fail') return {code:1};
            live=staged;
            if (mode==='apply-timeout') return {code:124};
            if (mode==='apply-throw') throw new Error('lost response');
            return {code:0};
        }
        throw new Error('unexpected simulated command');
    },
    sw_snap_take: () => ({ok:mode!=='no-snapshot',id:mode==='no-snapshot-id'?null:'snap',dir:'snap'}),
    sw_snap_restore() { events.push('rollback'); return {ok:true}; },
    sw_route_apply() {
        events.push('routes');
        if (mode==='route-throw') throw new Error('route error');
        if (mode==='route-incomplete') return {errors:[]};
        if (mode==='route-fail') return {applied:[],errors:['route error']};
        if (mode==='route-partial') return {applied:[],errors:['route error','failed undo']};
        state={ifaces:{candidate}};
        return {applied:[candidate],errors:[]};
    },
    sw__route_c8_apply(plan,current,path,res) {
        events.push('replay');
        replay=plain({plan,current,path,priority:res.rule_priority});
        if (mode==='undo-route-throw') throw new Error('undo error');
        if (mode==='undo-route-fail') return {errors:['table conflict']};
        state={ifaces:plain(plan)};
        return {applied:Object.values(plan),errors:[]};
    },
    sw__txn_verify() {
        if (mode==='verify-throw') throw new Error('verify error');
        if (mode==='verify-empty') return null;
        return {ran:true,nft:true,rule:true,errors:mode==='verify-fail'||mode.startsWith('undo-')?['invalid rule']:[]};
    },
    sw_model_load: () => next, sw_health_start() {}, swd_on_health_change() {},
    sw_dns_sync() { events.push('sync'); return {ok:true,errors:[]}; },
    sw_dns_self_enabled: m => m.settings.dns.mode !== 'off',
    sw_dns_self_refresh: null,
    sds_restore_sets() { events.push('stale-self-restore'); },
    d_bool: Boolean, d_now: () => 1, d_collect_states: () => ({}), d_effective_model: m => m,
    d_online_count: () => 2, d_watch_reason_ok: () => false, d_write_status() {}, d_counters_flush() {},
    d_logc() {}, D_MODS: {txn:true,snapshot:false}, d_legacy_apply() { throw new Error('unexpected legacy'); },
    d_try3(fn,...args) { if (mode === 'no-txn') return null; return fn(...args); },
});
for (const [mod,names] of Object.entries({
    common:'sw_bool',
    dns:'sdf_set_base',
    nft:'sw__nft_dns_setnames',
    route:'sw__route_records',
    txn:'sw__txn_c8_dns_keys sw__txn_c8_dns_snapshot sw__txn_c8_dns_restore sw_txn_apply sw__txn_fail '+
        'sw__txn_c8_table_present sw__txn_c8_live_table sw__txn_c8_undo sw__txn_prepare_text sw__txn_nft_exists sw__txn_is_full '+
        'sw__txn_applied_map sw__txn_applied_map_list sw__txn_stale',
    daemon:'d_c8_skip_self d_dns_tick d_dns_tick_and_replan d_txn_apply d_txn_norm d_apply_inner',
})) {
    const src=readFileSync(join(base,mod+'.uc'),'utf8').replaceAll('\r\n','\n');
    for (const name of names.split(' ')) {
        const def=src.match(new RegExp('^function '+name+'\\([^]*?^\\}', 'm'));
        assert.ok(def,name);
        vm.runInContext(def[0], h, {filename:mod+'.uc'});
    }
}

const reset = (testMode='normal') => {
    next=config();
    mode=testMode;
    initial=plain(oldState);
    state=plain(initial);
    live=oldText;
    disk='previous file';
    rollback=staged=replay=null;
    h.D={model:config(),dns_ok:true,nft_ok:true,route_ok:true,last_txn:{ok:true},generation:4,applied:['old']};
    events.length=0;
};
const run = (reason='state-change') => h.d_apply_inner(reason,{skip_geo_gate:true});
reset();
next.policies[0].domain.reverse();
assert.equal(run().ok,true);
assert.deepEqual(events,['read:d_a_v4,d_b_v4','routes','apply','restore:d_a_v4,d_b_v4','sync']);
assert.deepEqual(plain(h.D.applied),[candidate]);
assert.equal(disk,text);
assert.equal(live,text);
assert.equal(h.D.generation,5);
assert.equal(h.d_dns_tick_and_replan().skipped,true);

for (const change of [
    () => next.policies[1].domain.push('extra.example'),
    () => next.policies[1].family='both',
    () => next.policies.push(policy('b',['conflict.example'])),
]) {
    reset(); change();
    assert.equal(run().ok,true);
    assert.deepEqual(events,['read:d_a_v4','routes','apply','restore:d_a_v4','sync']);
}
reset();
for (const m of [next,h.D.model]) {
    m.settings.ipv6=true;
    m.policies[0].family='both';
    m.policies[1].family='ipv6';
}
assert.equal(run().ok,true);
assert.deepEqual(events,['read:d_a_v4,d_a_v6,d_b_v6','routes','apply','restore:d_a_v4,d_a_v6,d_b_v6','sync']);

for (const change of [
    () => next.settings.ipv6=true, () => h.D.model.settings.dns.mode='self',
    () => h.D.last_txn.ok=false, () => h.D.dns_ok=false, () => h.D.model=null,
]) {
    reset(); change();
    assert.equal(run().ok,true);
    assert.deepEqual(events,['routes','apply','sync']);
}
reset();
assert.equal(run('reconfigure').ok,true);
assert.deepEqual(events,['routes','apply','sync']);
reset();
next.settings.c8_profile=false;
assert.equal(run().ok,true);
assert.deepEqual(events,['legacy-cleanup','routes','apply','sync','stale-self-restore']);

const early=['no-txn','stale','no-check','no-snapshot','no-snapshot-id','table-query-fail','read-table-fail','invalid-table'];
const routeFailures=['route-fail','route-partial','route-throw','route-incomplete'];
const later=['apply-fail','apply-timeout','apply-throw','verify-fail','publish-fail','publish-throw','verify-throw','verify-empty'];
const undoFailures=['undo-route-fail','undo-route-throw','undo-nft-fail','undo-write-fail','undo-query-fail'];
for (const failure of [...early,...routeFailures,...later,...undoFailures]) {
    reset(failure);
    const res=run();
    assert.equal(res.ok,false,failure);
    assert.ok(res.errors.length>0);
    assert.deepEqual(plain(h.D.applied),['old']);
    assert.equal(h.D.generation,4);
    assert.equal(h.D.dns_ok,false);
    assert.equal(events.includes('sync'),false);
    assert.equal(events.includes('stale-self-restore'),false);
    assert.equal(events.includes('legacy-cleanup'),false);
    assert.equal(events.includes('rollback'),false,'generic snapshot restore would reload dnsmasq');
    assert.equal(disk,'previous file',failure);
    if (early.includes(failure)) assert.deepEqual(events,[]);
    if (routeFailures.includes(failure)) {
        assert.equal(res.rolled_back,false);
        assert.deepEqual(events,['read:d_a_v4,d_b_v4','routes']);
        if (failure==='route-partial') assert.ok(res.errors.some(e=>e.includes('failed undo')));
    }
    if (later.includes(failure) || undoFailures.includes(failure)) {
        assert.deepEqual(replay,{plan:initial.ifaces,current:{candidate},path:'state/applied.json',priority:1100});
        assert.equal(res.rolled_back,later.includes(failure),failure);
        if (failure==='apply-fail')
            assert.deepEqual(events,['read:d_a_v4,d_b_v4','routes','apply','replay']);
        else if (failure!=='undo-query-fail')
            assert.equal(rollback,'delete table inet smartwan\n'+oldText);
        if (undoFailures.includes(failure)) assert.ok(res.errors.some(e=>e.includes('恢复')));
    }
    if (!['undo-route-fail','undo-route-throw'].includes(failure)) assert.deepEqual(state.ifaces,initial.ifaces);
    if (!['undo-nft-fail','undo-write-fail','undo-query-fail'].includes(failure)) assert.equal(live,oldText,failure);
    h.D.model.settings.dns.mode='self';
    assert.equal(h.d_dns_tick_and_replan().skipped,true);
}
reset('verify-fail');
state=null;
live='';
assert.equal(run().rolled_back,true);
assert.deepEqual(replay,{plan:{},current:{candidate},path:'state/applied.json',priority:1000});
assert.equal(rollback,'delete table inet smartwan\n');
assert.equal(live,'');
reset();
state=null;
assert.equal(run().ok,false);
assert.deepEqual(events,[]);
for (const failure of ['readfail','restorefail']) {
    reset(failure);
    const result=run();
    assert.equal(result.ok,true);
    assert.ok(result.warnings.some(item=>item.includes('dnsmasq')));
}
console.log('C8 transaction checks passed (DNS, snapshot gate, exact route replay, first apply, partial rollback)');
