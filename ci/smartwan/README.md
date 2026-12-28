# C8 的 SmartWAN 预设

从全新的 [SmartWAN v1.2.2-r3](https://github.com/gzq7657/smartwan/tree/325074622b99a6630e460ca12c0c1d109e7db53e) 源码构建。以下命令只操作构建工作区里的上游副本。

```sh
python3 ci/smartwan/prepare.py "$SMARTWAN_SRC"
node ci/smartwan/verify.mjs "$SMARTWAN_SRC"
```

`prepare.py` 校验原始文件，替换 UCI 预设，保留五个上游 GEO 源，调整 `model.uc` 和 `nft.uc`，最后运行上游打包脚本并校验 `smartwand`。重复构建请使用干净的上游副本。固件工程另行放入 GEO 集合和首次发现标记。直接在 LuCI 更新官方 SmartWAN 包会覆盖这里的适配。

## 第一次启动

SmartWAN 的 LuCI 界面和后台管理进程可以运行，分流总开关默认关闭。先确认电信 `wan2` 和蜂窝 `wan` 均可用，LAN 网桥为 `br-lan`，客户端 DNS 经过路由器的 dnsmasq-full。MosDNS 可以继续作为它的上游。确认 Tailscale 与原有 IPv6 前缀委派正常后，再安排分流测试。配置中没有 PPPoE 密码、Tailscale 身份或用户备份。

## 开启后的 IPv4 策略

- `c8_download` 优先匹配部分 Steam、Epic 下载域名对应的 TCP 流量。[域名来源](https://github.com/v2fly/domain-list-community/blob/master/data/category-game-platforms-download)是下载站点清单。新连接在两条健康线路上按 1∶1 随机分配，会消耗移动流量。单条连接仍走一个出口。客户端绕开路由器 DNS、命中旧缓存或使用未列出的 CDN 时可能漏匹配，共用 CDN 地址也可能误匹配。
- `c8_primary` 让其余 LAN 公网 IPv4 流量优先走电信，包括游戏 UDP。电信被判离线时，新连接交给可用线路。双线均不可用时交回系统主路由表。已有会话保留，切换公网地址后可能需要重连。
- 双线各用三个 ICMP 目标，每个目标每轮四次。至少两个目标可达，丢包率超过 20% 或平均延迟超过默认 300 ms 会扣分。恢复要求丢包率不高于 5% 且延迟不高于默认 150 ms。延迟与丢包均由上游按多轮计分。应先确认三个目标在两条线上均稳定响应，再评估阈值。
- 分流限于从 `br-lan` 进入的 IPv4。路由器自身、其他入接口、Tailscale 的标记和出口、内网及 CGNAT 目标保留系统选路。IPv6 继续遵循系统配置。与 OAF 同时使用仍有连接标记重叠风险。

## 适配与验证边界

`settings.c8_profile=1` 限制自动发现只认 wan 区的 `wan2` 和 `wan`。策略段名决定两个特例，请保留原名。下载策略引用 dnsmasq 实际填充的聚合集合 `d_c8_download_v4`，且使用 `goto sched`，避免调度结束后又被低优先级规则覆盖。电信优先策略在目标不可用时也使用 `goto sched`，避免继续命中尚未撤销的电信默认路由。

`verify.mjs` 使用 Node 运行上游源码中兼容 JavaScript 的纯函数，模拟系统调用和 UCI 输入，检查五种线路状态、质量阈值、匹配顺序、标记和保护规则。实际 ucode、nftables 及双线表现仍需在具备恢复条件时验证。现场可核对 `nft list set inet smartwan d_c8_download_v4`、`nft list chain inet smartwan pre` 与 `nft list chain inet smartwan sched`，并用新连接确认出口。
