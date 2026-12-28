// Appended only to the disposable test copy, in place of d_main().
// No ubus or OpenWrt state is needed. Input is the package's actual UCI preset.
let fixture = json(sw__fs.readfile("fixture.json"));
let mock_cursor = {
    get_all: function(pkg, name) { return fixture[name]; },
    foreach: function(pkg, kind, cb) {
        if (pkg != "smartwan") return;
        for (let key in fixture)
            if (fixture[key].section == kind) cb(fixture[key]);
    }
};
sw_logx = function(cat, level, message) {
    if (level == "err") warn(message + "`n");
};
sw_log = function(level, message) { warn(message + "`n"); };
let cm = {settings:{}, balance:{}, geo:{}, ifaces:[], byName:{}, policies:[]};
sw__model_settings(cm, mock_cursor);
if (cm.settings.enabled || cm.settings.ipv6 || !cm.settings.c8_profile)
    die("Unexpected default state");
cm.settings.enabled = true;
sw__model_ifaces(cm, mock_cursor);
sw__model_balance(cm, mock_cursor);
sw__model_geo(cm, mock_cursor);
sw__model_policies(cm, mock_cursor);
if (length(cm.ifaces) != 2 || length(cm.policies) != 2 || length(sdf_desired(cm)) != 1)
    die(sprintf("Bad model: %J", cm));
let fixture_states = {
    wan2: { dev:"fake0", gw4:"198.51.100.1", src4:"198.51.100.2", state:"online" },
    wan: { dev:"fake1", gw4:"192.0.2.1", src4:"192.0.2.2", state:"online" }
};
// Replay the C8 ip-full diagnostic even on runners with a different iproute2.
let saved_run = sw_run;
let route_rows = [
    { table: "52", dst: "100.64.0.0/10" },
    { table: "254", dst: "default" },
    { table: "255", dst: "127.0.0.1" }
];
sw_run = function(cmd, timeout) {
    if (cmd == "ip -4 -N -o route show table 100")
        return { code: 2, out: "Dump terminated\n" };
    if (cmd == "ip -4 -N -d -j route show table all")
        return { code: 0, out: sprintf("%J", route_rows) };
    die("Unexpected route probe: " + cmd);
};
let absent_route = sw__route_c8_check("100", null, []);
if (absent_route == null || absent_route.rule || absent_route.route)
    die("C8 empty table check failed");
for (let id in [100, "100", "main", null]) {
    route_rows[3] = { table: id, dst: "198.51.100.0/24" };
    if (sw__route_c8_check("100", null, []) != null)
        die("Accepted occupied or indeterminate C8 table");
}
sw_run = saved_run;
let record = null;
// Persist across calls as JSON without writing to the runner's /var/run.
sw_read_json = function(path) { return record == null ? null : json(record); };
sw_write_json = function(path, obj) { record = sprintf("%J", obj); return true; };
for (let i = 0; i < 2; i++) {
    let result = sw_route_apply(cm, fixture_states);
    if (length(result.errors) || length(result.applied) != 2)
        die(sprintf("Route apply #%d failed: %J", i, result));
}
for (let state in ["online-online","offline-online","disabled-online","online-offline","offline-offline"]) {
    let pair = split(state, "-");
    fixture_states.wan2.state = pair[0];
    fixture_states.wan.state = pair[1];
    let cx = sw__nft_build_ctx(cm, fixture_states, {});
    let full = sw__nft_generate(cx);
    let update = sw__nft_generate_sched(cx);
    for (let kind, text in {full: full, update: update}) {
        let file = kind + "-" + state + ".nft";
        if (sw__fs.readfile(file) != text)
            die(sprintf("Native and simulated rules differ for %s:\n%s", file, text));
    }
}
print("Native ucode matched all five full and incremental rulesets, and both route applications succeeded.\n");
