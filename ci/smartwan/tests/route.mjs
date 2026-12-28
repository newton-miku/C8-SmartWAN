// SPDX-License-Identifier: GPL-2.0-or-later
// node route.mjs <source>. No shell, network or router access.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isIPv4 } from 'node:net';
import { format } from 'node:util';
import vm from 'node:vm';

const root = join(process.argv[2] || '.', 'smartwan/files/usr/share/smartwan');
const plain = obj => JSON.parse(JSON.stringify(obj));
const mutations = [];
let store, routes, rules, fail, writeOK, extra, invalidRead, miss, probe;
let missingReply, allReply, allReads;
const reset = () => {
    store = null;
    routes = new Map();
    rules = new Map();
    mutations.length = 0;
    fail = null;
    extra = '';
    invalidRead = '';
    writeOK = true;
    miss = false;
    probe = {};
    missingReply = null;
    allReply = null;
    allReads = 0;
};
const h = vm.createContext({
    type: v => Array.isArray(v) ? 'array' : v == null ? 'null' : typeof v === 'boolean' ? 'bool' :
        Number.isInteger(v) ? 'int' : typeof v,
    sw_hex: Number, sw_hexstr: v => '0x' + v.toString(16), sw_bool: Boolean,
    int: v => +v, json: JSON.parse, length: v => v.length, substr: (s,i,n) => s.substr(i,n), sprintf: format,
    join: (s,a) => a.join(s), split: (v,sep) => v.split(sep), trim: s => s.trim(),
    sw__trim: s => s.trim(), sw__lc: s => s.toLowerCase(), sw__contains: (s,t) => s.includes(t),
    sw__split: (s,sep) => s.split(sep), sw__index_of: (s,t)=>s.indexOf(t), sw__is_digits: s => /^\d+$/.test(s),
    sw__keys: Object.keys, sw__push: (a,v) => a.push(v), sw__obj: v => v || {}, sw_logx(){}, sw_log(){},
    sw__is_token: v => /^[\w.-]+$/.test(v), sw__norm_v4: v => isIPv4(v) ? v : null, sw__norm_v6: () => null,
    sw_mono: () => 42, sw_state_dir: () => 'state', sw_read_json: () => plain(store),
    sw_write_json(path, value) { if (!writeOK) return false; store = plain(value); return true; },
    sw__status_find: (s,n) => s[n], sw_route_status: () => null,
    sw_run(cmd) {
        if (invalidRead && cmd.includes(invalidRead)) return {code: 1, out:'read failed'};
        if (cmd==='ip -6 rule show') return {code:0, out:'1002: from all fwmark 0x9/0xff lookup 100\n'};
        if (cmd==='ip rule show' || cmd==='ip -4 -N -o rule show') {
            const out = ['0:\tfrom all lookup 255', '32766:\tfrom all lookup 254',
                '5230:\tfrom all lookup 52', '1004:\tfrom all fwmark 0x8/0xff lookup 222',
                '3000:\tfrom all fwmark 0x7/0xff lookup 111', ...rules.values(),extra];
            return {code:0,out:out.join('\n')};
        }
        if (cmd==='ip -4 -N -d -j route show table all') {
            allReads++;
            return allReply;
        }
        const query = cmd.match(/^ip -4 -N -o route show table (\d+)$/);
        if (query) {
            if (probe[query[1]]) return {code:0,out:probe[query[1]]};
            if (missingReply && !routes.has(query[1])) return missingReply;
            if (miss && !routes.has(query[1])) return {code:2,out:'Error: ipv4: FIB table does not exist.\nDump terminated\n'};
            return {code:0,out:routes.get(query[1])||''};
        }
        mutations.push(cmd);
        assert.ok(!cmd.includes('flush') && !cmd.includes('replace') && !cmd.includes('-6'),cmd);
        if (fail && cmd.includes(fail)) return {code:2,out:'simulated failure'};
        const rule = cmd.match(/^ip -4 rule (add|del) fwmark (\S+) table (\d+) priority (\d+) protocol 242$/);
        if (rule) {
            const [,op,mark,t,p] = rule;
            const text = p + ':\tfrom all fwmark ' + mark + ' lookup ' + t;
            if (op==='add') { assert.equal(rules.has(t),false); rules.set(t,text); }
            else if (rules.get(t)===text) rules.delete(t);
            return {code:0,out:''};
        }
        const route = cmd.match(/^ip -4 route (add|del) default via (\S+) dev (\S+) table (\d+) proto 242( src \S+)?$/);
        assert.ok(route,cmd);
        const [,op,gw,dev,t,src] = route;
        const text = 'default via ' + gw + ' dev ' + dev + ' proto 242' + (src||'');
        if (op==='add') { assert.equal(routes.has(t),false); routes.set(t,text); }
        else if (routes.get(t)===text) routes.delete(t);
        return {code:0,out:''};
    },
});
for (const [mod,names] of Object.entries({
    common:'sw__split_ws sw__exec_quiet sw__exec_ok sw__parse_cidr',
    route:'sw__route_rule_is_ours sw__route_prio_collect sw__route_prio_scan sw__route_prio_pick sw__route_l3 '+
        'sw__route_records sw__route_c8_owned sw__route_c8_spec sw__route_c8_table_empty sw__route_c8_check sw__route_c8_apply '+
        'sw__route_drop_record sw__route_drop_proxy_rules sw__route_drop_policy_rules sw_route_apply sw_route_cleanup'
})) {
    const src = readFileSync(join(root,mod+'.uc'),'utf8').replaceAll('\r\n','\n');
    for (const name of names.split(' ')) {
        const code = src.match(new RegExp('^function '+name+'\\([^]*?^\\}', 'm'));
        assert.ok(code,name);
        vm.runInContext(code[0],h,{filename:mod+'.uc'});
    }
}
const model = start => ({
    settings:{enabled:true,c8_profile:true,ipv6:false,mark_mask:0x1f000000,rule_priority:1000,table_start:start},
    ifaces:['wan2','wan'].map((name,i)=>({name,network:name,index:i,mark:0x10000000+i*0x01000000,
        table:start+i,enabled:true,family:'ipv4'})),
});
const status = {
    wan2:{dev:'pppoe-wan2',gw4:'198.51.100.1',src4:'198.51.100.11'},
    wan:{dev:'wwan0',gw4:'192.0.2.1',src4:'192.0.2.3'},
};
const apply = (s=status,base=100) => h.sw_route_apply(model(base),s);
const pass = r => assert.deepEqual(plain(r.errors),[]);
const reject = r => assert.ok(r.errors.length>0);

// On C8 ip-full 6.18 may omit the missing-FIB diagnostic. A generic dump
// failure alone must never count as an empty table.
const terminated = {code:2, out:'  Dump terminated\n'};
const main = {table:'254',dst:'default'};
const local = {table:'255',dst:'127.0.0.1'};
const snapshot = [main,local,{table:'52',dst:'100.64.0.0/10'},{table:254,dst:'192.0.2.2/32'}];
const dump = rows => ({code:0,out:JSON.stringify(rows)+'\n'});
const simulate = (reply, missing=terminated) => {
    reset();
    missingReply = missing;
    allReply = reply;
};
const blocked = expectedReads => {
    reject(apply());
    assert.equal(allReads,expectedReads);
    assert.equal(mutations.length,0);
    assert.equal(store,null);
};
simulate(dump(snapshot));
pass(apply());
assert.equal(allReads,2);
assert.equal(mutations.length,4);
mutations.length=0;
pass(apply());
assert.equal(mutations.length,0);
assert.equal(allReads,2);
for (const missing of [
    {code:1,out:'Dump terminated'}, {code:124,out:'Dump terminated'}, {code:'2',out:'Dump terminated'},
    {code:2,out:'network error\nDump terminated'}, {code:2,out:'Dump terminated\nother error'},
    {code:2,out:'Error: ipv4: FIB table does not exist.\nother error'}, {code:2,out:''}
]) {
    simulate(dump(snapshot),missing);
    blocked(0);
}
for (const reply of [
    null, {}, {out:'[]'}, {code:0,out:null}, {code:0,out:''}, {code:0,out:'[{]'},
    {code:1,out:dump(snapshot).out}, {code:'0',out:dump(snapshot).out},
    {code:0,out:dump(snapshot).out+'Dump terminated'}, {code:0,out:'error\n'+dump(snapshot).out},
    dump({}), dump([]), dump([local]), dump([main]), dump([...snapshot,null]),
    dump([...snapshot,{table:100,dst:'default'}]), dump([...snapshot,{table:'100',dst:'203.0.113.42'}]),
    dump([...snapshot,{dst:'default'}]), dump([...snapshot,{table:'254'}]),
    ...[0, -1, 0x100000000, 7.5, false, {}, null, '', '01', '0100', '0xff', '1e2', 'main', '255 ']
        .map(table => dump([...snapshot,{table,dst:'default'}])),
    ...[null, false, 12, '', ' default', '::1', '192.0.2.256', '192.0.2.0/33', '203.0.113.1/xy']
        .map(dst => dump([...snapshot,{table:254,dst}]))
]) {
    simulate(reply);
    blocked(1);
}
simulate(dump([...snapshot,{table:'101',dst:'203.0.113.0/24'}]));
blocked(2);
simulate(dump(snapshot));
extra='1200:\tfrom all lookup 100';
blocked(0);
for (const base of [0,52,253,254,255]) {
    simulate(dump(snapshot));
    reject(apply(status,base));
    assert.equal(allReads,0);
    assert.equal(mutations.length,0);
}
reset();
miss=true;
const first=apply();
pass(first);
assert.equal(allReads,0);
assert.equal(first.applied.length,2);
assert.equal(first.rule_priority,1050);
assert.equal(mutations.length,4);
assert.equal(rules.get('100'),'1050:\tfrom all fwmark 0x10000000/0x1f000000 lookup 100');
assert.equal(rules.get('101'),'1051:\tfrom all fwmark 0x11000000/0x1f000000 lookup 101');
mutations.length=0;
pass(apply());
pass(apply());
assert.equal(mutations.length,0);
rules.delete('100');
pass(apply());
assert.equal(mutations.length,1);
assert.match(mutations[0],/rule add/);
mutations.length=0;
const changed={...status,wan:{...status.wan,gw4:'192.0.2.2'}};
pass(apply(changed));
assert.equal(mutations.length,2);
assert.match(mutations[0],/route del default via 192\.0\.2\.1/);
assert.match(mutations[1],/route add default via 192\.0\.2\.2/);
pass(apply({wan2:status.wan2}));
assert.equal(rules.size,1);
assert.equal(routes.size,1);
pass(apply());
assert.equal(rules.size,2);
assert.equal(routes.size,2);
mutations.length=0;
extra='1200:\tfrom all to 198.51.100.0/24 lookup 101';
reject(apply(changed));
assert.equal(mutations.length,0);
extra='';
const existing=routes.get('101');
for (const text of [existing+'\n203.0.113.0/24 dev vpn1',existing.replace('proto 242','proto 42'),
    existing.replace('wwan0','tun0'), existing.replace('192.0.2.1','192.0.2.99')]) {
    probe['101']=text;
    reject(apply(changed));
    assert.equal(mutations.length,0);
}
probe={};
const previous=plain(store);
const endpoints=Array.from(routes);
writeOK=false;
reject(apply(changed));
assert.deepEqual(Array.from(routes),endpoints);
assert.deepEqual(store,previous);
writeOK=true;
pass(apply());
pass(h.sw_route_cleanup(first.applied));
assert.equal(routes.size,0);
assert.equal(rules.size,0);
pass(apply());
assert.equal(routes.size,2);
pass(h.sw_route_cleanup(null));
assert.equal(routes.size,0);
assert.equal(rules.size,0);
for (const base of [51,52,252,253,254,255]) {
    reset(); reject(apply(status,base)); assert.equal(mutations.length,0);
}
for (const failure of ['-N -o rule show','route show table 101']) {
    reset(); invalidRead=failure;
    reject(apply()); assert.equal(mutations.length,0);
}
reset();
extra = '1051:\tfrom all fwmark 0x11000000/0x1f000000 lookup 101';
reject(apply()); assert.equal(mutations.length,0);
reset();
routes.set('101','default via 10.10.10.1 dev another');
reject(apply()); assert.equal(mutations.length,0);
reset();
fail='rule add fwmark 0x11000000';
reject(apply());
assert.equal(routes.size,0);
assert.equal(rules.size,0);
assert.equal(store,null);
fail=null;
pass(apply());
mutations.length=0;
const malformed=plain(store.ifaces.wan);
malformed.mask='0xff';
reject(h.sw_route_cleanup([malformed]));
const unknown=plain(store.ifaces.wan);
delete unknown.c8_profile;
reject(h.sw_route_cleanup([unknown]));
assert.equal(mutations.length,0);
const before=plain(store);
pass(apply(status,120));
assert.equal(routes.has('100'),false);
assert.equal(rules.has('101'),false);
assert.equal(routes.size,2);
pass(h.sw__route_c8_apply(before.ifaces,store.ifaces,'state/applied.json',{applied:[],errors:[],rule_priority:1050}));
assert.equal(routes.has('100'),true);
assert.equal(rules.has('101'),true);
assert.equal(routes.size,2);
mutations.length=0;
pass(apply());
assert.equal(mutations.length,0);
console.log('C8 route ownership checks passed (reapply, refusal, exact cleanup, partial failure, undo)');
