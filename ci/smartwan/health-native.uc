// Uses the loaded C8 model cm. This isolated process has no daemon callbacks.
// Only calculate the actual scheduler output. Never change live routes or nft.
sw_logx = function(cat, level, message) {};
sw_log = function(level, message) {};
shf_notify = function(name, old, next) {};
let has_gateway = true;
let test_report = {ok_count:3, loss:0, rtt_avg:25};
sw_route_status = function(name) {
    if (name == "wan2")
        return {up:true, dev:"fake0", gw4:has_gateway ? "198.51.100.1" : null, src4:"198.51.100.2"};
    if (name == "wan")
        return {up:true, dev:"fake1", gw4:"192.0.2.1", src4:"192.0.2.2"};
    die("Unexpected simulated network");
};
shf_run_probe = function(rec) { return test_report; };
let cable = shf_record_new(cm, cm.byName.wan2);
let cellular = shf_record_new(cm, cm.byName.wan);
for (let rec in [cable, cellular]) {
    rec.c8_profile = cm.settings.c8_profile;
    if (!rec.c8_profile || rec.up != 3 || rec.down != 3 || rec.reliability != 2 ||
        !rec.quality_check || rec.loss_fail != 20 || rec.loss_recover != 5 ||
        rec.latency_fail != 300 || rec.latency_recover != 150 || rec.flush_conntrack)
        die("Unexpected health profile");
    if (shf_step(rec) != "online") die("Initial healthy state unavailable");
}
let checks = 0;
let expect_pools = function(expected_download, expected_primary) {
    let states = {};
    for (let rec in [cable, cellular])
        states[rec.name] = {dev:rec.dev, gw4:rec.gw4, src4:rec.src4, state:shf_ext_state(rec)};
    let cx = sw__nft_build_ctx(cm, states, {});
    let found = 0;
    for (let ch in sw__nft_schedulers(cx)) {
        if (ch.name != "pool_0" && ch.name != "pool_1") continue;
        let rule = join(" ", ch.lines);
        let x = index(rule, "0x10000000") >= 0;
        let y = index(rule, "0x11000000") >= 0;
        let actual = (x ? 1 : 0) + (y ? 2 : 0);
        if (actual != (ch.name == "pool_0" ? expected_download : expected_primary) ||
            (!actual && rule != "return") || (actual == 3 && index(rule,"numgen random mod 2") < 0))
            die(sprintf("Scheduler mismatch: %s %s", ch.name, rule));
        found++;
    }
    if (found != 2) die("Missing C8 pools");
    checks++;
};
let probe_round = function(line, count, loss, rtt, result, download, primary) {
    test_report = {ok_count:count, loss:loss, rtt_avg:rtt};
    let state = shf_step(line);
    if (state != result) die(sprintf("State mismatch at step %d: %s vs %s", checks, state, result));
    expect_pools(download, primary);
};
expect_pools(3,1);
for (let fault in [[3,25,40], [1,0,40], [3,0,301]]) {
    let visible = fault[0] == 1 ? "online" : "degraded";
    probe_round(cable, fault[0], fault[1], fault[2], visible,3,1);
    probe_round(cable, fault[0], fault[1], fault[2], visible,3,1);
    probe_round(cable, 3,20,300, "degraded",3,1); // hold resets failure streak
    probe_round(cable, fault[0], fault[1], fault[2], visible,3,1);
    probe_round(cable, fault[0], fault[1], fault[2], visible,3,1);
    probe_round(cable, fault[0], fault[1], fault[2], "offline",2,2);
    probe_round(cable, 3,0,45, "offline",2,2);
    probe_round(cable, 3,0,45, "offline",2,2);
    probe_round(cable, 3,6,45, "offline",2,2); // hold resets recovery streak
    probe_round(cable, 2,5,150, "offline",2,2);
    probe_round(cable, 2,5,150, "offline",2,2);
    probe_round(cable, 2,5,150, "online",3,1);
}
has_gateway = false;
probe_round(cable,3,0,20,"disabled",2,2);
probe_round(cellular,0,100,0,"online",2,2);
probe_round(cellular,0,100,0,"online",2,2);
probe_round(cellular,0,100,0,"offline",0,0);
has_gateway = true;
probe_round(cable,3,0,20,"online",1,1);
probe_round(cellular,3,0,20,"offline",1,1);
probe_round(cellular,3,0,20,"offline",1,1);
probe_round(cellular,3,0,20,"online",3,1);
print(sprintf("C8 simulated health transitions and both scheduler pools passed %d checks\n", checks));
