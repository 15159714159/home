# 自主唤醒 P0+P1+P2：让位 / 接回闹钟 / 让模型自己承诺时间（给 Sonnet 执行）

> ## ✅ 已执行完毕（2026-12-02 18:23–19:07，线上 garden-agent）
>
> **本文件现在只有历史参考价值，不要再按它执行。** 实际落地与本文档的差异：
>
> | 项 | 实际做法 |
> |---|---|
> | 备份 | `src/{server,supabaseClient,toolsRegistry}.js.bak_20261202_182300_wakeyield` |
> | 行号 | **全部过期**。线上 server.js 已从 2167 行长到 2300+ 行，锚点认代码片段不认行号 |
> | 打断处理 | 本文只写了"返回后检查 aborted"这一条路。实际还必须接 **`runChatLoop` 抛 AbortError** 那条路（`chatEngine.js` 用 `AbortSignal.any`），否则被打断会落到 catch 里记成"执行失败" |
> | 超时日志 | 加了 `controller.__timedOut` 区分"被用户打断"和"看门狗超时"，两者措辞不同 |
> | 验证结果 | 闹钟延迟 41 秒触发；打断后 `wake_sessions` 与卡片数均不增；静默门槛 39 秒内命中；`remind_me` 全链路通；锁探测 2.6ms；`cache_read=68108` 缓存正常 |
> | 未修的小副作用 | `index.html:9774` 仍会在前端内存里标 `local.notified=1`（只影响角标，不落库）。留给前端 UI 改完后处理 |
>
> 回滚：把上述三个 `.bak_20261202_182300_wakeyield` 复制回原名，`systemctl restart garden-agent`。

> 前序：本任务书基于 2026-08-24 死锁修复 + 同批体验修缮（`wake-self-deadlock-fix-plan-for-sonnet.md`、
> `wake-experience-plan-for-sonnet.md`）都已执行完毕的代码状态。
> 如果那两份还有没跑完的，先跑完；本份的锚点行号是按那之后的样子标的。

## 背景：三个已被证实的问题

这三条都不是"理论上可能"，是读代码读出来的既成事实。

**① 用户发言不会打断正在跑的私人时间。**
`activeChatGens`（`server.js:66`）只登记 `/chat-main/send`、`/chat-main/regenerate` 的生成，
唤醒路径上**没有任何 AbortController、没有 interrupted 标志**。一场私人时间最长 10 分钟
（`WAKE_SESSION_TIMEOUT_MS`）、最多 12 轮工具；期间用户发消息，聊天照常跑，但那场私人时间
会在后台继续烧 token，跑完还会往对话里补一张 `wake_session` 卡片、`[share:]` 还会推手机。
**用户正在说话，它却在旁边自言自语。**

**② 没有任何"别在人家说话时醒"的门槛。**
`wakeEngine.js::tick()` 只挡三件事：状态没加载、已经在跑、安静时段 02:00–07:00、开关关闭。
没有"用户最近 N 分钟活跃"，没有"上次醒来 N 分钟内别重复"。用户发完消息 30 秒后它自己醒来开一场
私人时间是完全可能的。

**③ 模型让 AI 记的"提醒我"是空转的。**
`index.html:9759-9765` 的注释自己写明了：迁移到 garden-agent 之后浏览器不再直接调 LLM，
`claimDueChecklistAlarms()` 认领到期的清单项之后**什么都不做**，"等后端补上对应端点
（比如 `/chat-main/nudge`）再把这段接回去"。
而模型早就被教会写 `[checklist: {"action":"add","body":"…","at":"07:00"}]`（`index.html:2699`），
`resolveTriggerAt()`（`index.html:9715`）也把 `at`/`in` 正确解析成了 `trigger_at` 存进表。
**数据全在，只是没人来取。** 更糟的是 `server.js:1691` 的 `claim-alarms` 会先把它们标成
`notified=1` —— 前端每 30 秒轮询一次，**把这个提醒彻底吃掉**。

## 环境信息

- 服务器：`ssh admin@47.107.161.135`（免密），提权 `sudo -n`；访问 /root 下文件统一 `sudo -n sh -c '...'` 包一层
- 服务：`garden-agent.service`，代码 `/root/galatea-garden-agent/src/`，应用日志 `/root/galatea-garden-agent/server.log`（journalctl 只有启停）
- **改任何文件前先做 `.bak_日期_时间` 备份**（现场惯例，这台机上另有 AI 在改代码）
- 改完 `node --check` 语法自检再 `sudo -n systemctl restart garden-agent`
- 本机副本参考：`C:\Users\MI\Desktop\home\_tmp_live_b\server.js`（1871 行）、
  `_planA\wakeEngine.js`（213 行）、`_planA\supabaseClient.js`（290 行）、
  `_tmp_pull\toolsRegistry.js`（132 行）、`_planA\_livesync\chatEngine.js`（`runChatLoop` 的
  `controller` 支持在 336/382 行）
- **行号以本机副本为准**，线上可能差几行；每个锚点都给了代码片段，认片段不认行号

## 红线（贯穿全程，不许碰）

- 不动 `QUIET_HOURS`（02:00–07:00）、不动 `LAMBDA0`/`WAKE_TUNABLES` 的任何频率参数
- 不动锁机制（`withLock` / `withLockOrSkip` / `mutexTail`）；`runWakeSpontaneous` 保持
  "锁外跑、内部各写点自己 withLock"的模式，**绝不许再包外层锁**（2026-08-24 自死锁事故）
- 不动缓存前缀的**结构**：`systemBlocks` 的顺序与内容、tools 数组的顺序与分组、4 个
  `cache_control` 断点的位置。**唯一的例外是 P2 往 `TOOLS_REGISTRY` 里加 `remind_me`**——
  这会改变 tools 数组的字节，让所有路径的缓存一次性重建。这是新增工具不可避免的既成成本，
  一次性、可接受；**除此之外任何一处字节变化都是越界**。
- 不动推送语义：独白不推手机，只有 `[share:]` 推；聊天回复不推
- 不动 `/wake`、`/chat-main/bookclub-check` 两条路径（`runWakeAction`/`runBookclubCheck`）
- 不改前端 `index.html`（本批次纯后端；唯一可选项见 P1-2 的备注）

## 设计原则（写改动前先读这条）

**唤醒有两个来由，来由决定措辞，私人时间只决定自由度。**

| | 有来由的回来 | 没有来由的私人时间 |
|---|---|---|
| 谁定的 | 清单 `trigger_at` 到期（P1/P2） | `wakeEngine.js` 的 OU + hazard 积分 |
| 什么时候 | **独立轮询，每 60 秒查一次**，到点就响（不被静默门槛/安静时段/去重窗口拦） | 概率引擎自己的 tick，过静默门槛 15 分钟 + 去重窗口 10 分钟 |
| 触发消息 | 说清"你之前给这件事定了时间" | 现在那套「随便你」的亲笔小提示 |
| 落库 | 卡片 + 推送规则照旧 | 卡片 + 推送规则照旧 |

**为什么闹钟必须独立轮询**：`wakeEngine.js::tick()` 只在 hazard 积分追上阈值时才调
`onTrigger`（平均 30 分钟，长尾可能更久）。把闹钟判断塞进 `onTrigger`，"+10 分钟"定的闹钟
会被拖到下一次概率触发，等一小时以上——等于没修。**这是本任务书最容易做错的一处。**

这跟"调度数值绝不进 prompt"的原则**不冲突**：`闹钟 09:00 到了` 是调度数值，不许进；
`你之前给这件事定了时间，现在到点了` 是内容，本来就该进。前者隐藏、后者呈现。

---

# P0：让它学会让位

目标：用户一开口，正在跑的私人时间立刻停手，且**不留痕迹**（用户拍板选 A：全丢）。

## P0-1 加两个进程内状态

`server.js`，紧跟 `const activeChatGens = new Map();`（约 66 行）之后：

```js
// 进行中私人时间的 AbortController。用户发消息（/chat-main/send、/chat-main/regenerate）
// 时立刻 abort 掉——他人在说话，它不该在旁边自言自语（2026-12 用户拍板）。
// 与 activeChatGens 互不相干：那边是"用户撤回触发消息"，这边是"用户开口打断自主行为"。
let activeWakeAbort = null;
// 上次私人时间结束时刻（毫秒）。tick 的去重窗口用：刚醒过就别马上再醒。
let lastWakeEndedAt = 0;
```

## P0-2 `runWakeSpontaneous` 收 controller

签名改成 `async function runWakeSpontaneous(controller, trigger)`（约 372 行），并做四处植入：

**a) 传进 LLM 循环**（约 523 行）：

```js
const result = await runChatLoop({ cfg: engineCfg, wireMessages, systemBlocks, tools, maxRounds: toolRoundLimit, announceRemainingRounds: true, onRoundText, controller });
```

`chatEngine.js` 已经支持（`runChatLoop({..., controller})` → `AbortSignal.any([controller.signal, timeoutSignal])`，约 336/382 行），不用改 `chatEngine.js`。

**b) `onRoundText` 加中止闸**（约 502 行，函数体第一行）：

```js
const onRoundText = (roundText) => {
  // 用户已经开口：这一轮的产出一个字都不要。已经落库的 share 不回滚
  //（它发生在用户开口之前，属于真实发生过的过去），只保证之后不再产生新痕迹。
  if (controller && controller.signal.aborted) return;
  const { cleanText, share } = extractShareMarker(roundText || '');
  ...
```

**c) 跑完之后、任何落库之前加总闸**（约 524 行，`await Promise.allSettled(sharePushes);` 之后）：

```js
await Promise.allSettled(sharePushes);
// 🔧 用户拍板 A（2026-12）：被打断的场次全丢——不写 wake_sessions、不写卡片、
// 不发通知、不上报心潮。他人在的时候，它不该留下半截痕迹。
// 注意顺序：这一段必须在 pushRecentUsage 之前，否则被丢弃的场次还会污染用量统计。
if (controller && controller.signal.aborted) {
  console.log('[wake-engine] 私人时间被用户发言打断，本轮全部丢弃（不落库、不上卡片）');
  return { skipped: true, interrupted: true };
}
```

这一段之后的所有内容（`finishChatTurn`、session 落盘、`judge.maybeWake`、卡片写回、日志）
自然全部跳过——**不要**在中间再插别的判断。

**d) 闹钟成功后认领**（`pushRecentUsage` 之后紧接，见 P1-3）。

## P0-3 `startWakeEngine` 接线 + 独立的闹钟轮询

> ⚠️ **这里有个必须避开的陷阱，先读这一段再动手。**
> `wakeEngine.js::tick()` 只在 hazard 积分追上阈值时才调用 `onTrigger`（平均 30 分钟一次，
> 偏差很大可能更久）。**把闹钟判断塞进 `onTrigger` 是错的**——"+10 分钟"定的闹钟会被拖到
> 下一次概率触发，可能等一小时以上，等于没修。
> 所以闹钟走**独立轮询**，不进概率引擎。两条路各管各的，只共用一个"现在有没有唤醒在跑"的闸：
>
> | 路 | 触发 | 频率 | 受什么限制 |
> |---|---|---|---|
> | 闹钟轮询 | 清单 `trigger_at` 到期 | 固定每 60 秒查一次 | 只在"没有唤醒在跑、聊天不在生成中"时开 |
> | 概率引擎 | hazard 积分追阈值 | `wakeEngine.js` 自己的 tick | 静默门槛 15 分钟 + 去重窗口 10 分钟 |

`server.js` 末尾（约 1860–1868 行），把：

```js
startWakeEngine({ onTrigger: () => withTimeout(runWakeSpontaneous(), WAKE_SESSION_TIMEOUT_MS, '[wake-engine] 私人时间') });
```

改成：

```js
// 现在是否已经有一场唤醒在跑。闹钟轮询和概率引擎共用这一个闸，
// 防止"闹钟响了"和"概率刚好也中"同时开两场、往同一个对话里插两张卡片。
let wakeBusy = false;

// 统一入口：任何来由的唤醒都从这里进，负责占用/释放 wakeBusy、挂 controller、记结束时刻。
async function runWakeOnce(trigger) {
  if (wakeBusy) return { skipped: true, reason: 'wake_busy' };
  wakeBusy = true;
  const ctrl = new AbortController();
  activeWakeAbort = ctrl;
  try {
    return await withTimeout(runWakeSpontaneous(ctrl, trigger), WAKE_SESSION_TIMEOUT_MS, '[wake-engine] 私人时间', ctrl);
  } finally {
    if (activeWakeAbort === ctrl) activeWakeAbort = null;
    lastWakeEndedAt = Date.now();
    wakeBusy = false;
  }
}

// 🔧 闹钟轮询（2026-12）：独立于概率引擎，每 60 秒查一次到期的清单闹钟。
// - 为什么不能用 wakeEngine 的 onTrigger：那个只有 hazard 追上阈值才调用（平均半小时，
//   可能更久），"+10 分钟"的闹钟会被拖成"+1 小时"，等于没修。
// - 为什么不受 QUIET_HOURS 限制：那是给"自己醒来"的安静时段；用户亲手定的提醒
//   （哪怕是凌晨三点）该照常响。这一条是有意的，别按旧 plan 改回去。
// - 为什么不等"用户静默 15 分钟"：那条是给无来由的私人时间的；闹钟是承诺，到点就该到点。
// - 唯一会往后推的情况：聊天正在生成中（activeChatGens 非空）——等它回完再说，
//   避免在用户等回复的当口插一段自主发言。最多推迟到下一个 60 秒 tick。
async function alarmTick() {
  if (wakeBusy) return;            // 已经有一场在跑，下一轮再说
  if (activeChatGens.size) return; // 用户正在等回复，让它先回完
  const alarm = await pickDueAlarm();
  if (!alarm) return;
  console.log(`[wake-engine] 闹钟到点：${String(alarm.body || '').slice(0, 40)}`);
  try {
    await runWakeOnce({ kind: 'alarm', alarm });
  } catch (e) {
    console.error('[wake-engine] 闹钟唤醒失败，保持 notified=0 下轮重试', e.message || e);
  }
}

if (process.env.WAKE_ENGINE_ENABLED === '1') {
  // 注意：runWakeSpontaneous 内部每个 chats(main) 写点已经各自 withLock 排队
  // （wake-engine:share / wake-engine:session-trace），这里绝不能再包 withLockOrSkip——
  // 外层持锁 + 内部排队等同一把不可重入的锁 = 自死锁（2026-08-24 事故）。
  // 防重入由 wakeBusy 保证，不需要靠这把锁。
  startWakeEngine({
    onTrigger: async () => {
      // 概率引擎这一路只管"没有来由的私人时间"，所以只要过这两道门。
      const idleFor = Date.now() - lastChatActivityAt;
      if (idleFor < WAKE_SILENCE_GATE_MS) {
        console.log(`[wake-engine] 本轮不醒：user_active（用户 ${Math.round(idleFor / 60000)} 分钟前说过话）`);
        return { skipped: true, reason: 'user_active' };
      }
      if (Date.now() - lastWakeEndedAt < WAKE_DEDUP_MS) {
        console.log('[wake-engine] 本轮不醒：recently_woke');
        return { skipped: true, reason: 'recently_woke' };
      }
      return runWakeOnce({ kind: 'spontaneous' });
    },
  });
  // 闹钟轮询：先跑一次，之后每 60 秒一次；unref 掉，别拖住进程退出。
  alarmTick().catch(e => console.warn('[wake-engine] 闹钟轮询异常', e.message || e));
  const alarmTimer = setInterval(() => {
    alarmTick().catch(e => console.warn('[wake-engine] 闹钟轮询异常', e.message || e));
  }, 60 * 1000);
  if (alarmTimer.unref) alarmTimer.unref();
  startPersonalityScheduler();
}
```

常量放在 `WAKE_SESSION_TIMEOUT_MS` 旁边（约 1851 行）：

```js
// 🔧 用户在这么多毫秒内说过话就不醒（2026-12）。取 15 分钟与 wake_UP 的巡检静默门槛一致：
// 短于这个数，"刚聊完它自己又醒"仍然会发生；长于这个数，独处时它显得太迟钝。
// ⚠️ 只作用于"没有来由的私人时间"，不作用于闹钟——闹钟是承诺，见 alarmTick 的注释。
const WAKE_SILENCE_GATE_MS = 15 * 60 * 1000;
// 🔧 两次私人时间的最小间隔（去重窗口）。取 10 分钟，防止"概率刚好连中两次"。
// 同样只管私人时间，不管闹钟（两条闹钟挨很近应该各响各的）。
const WAKE_DEDUP_MS = 10 * 60 * 1000;
```

**已知取舍（写进注释，别改）**：概率引擎被静默门槛拦下时，`wakeEngine.js` 的 hazard 积分
已经在 `onTrigger` 之前被重置了（它的 tick 是"结算→重置→调用 onTrigger"）。被拦下的那一轮
会重新抽阈值，概率从头开始。这会让实际间隔比设定的平均值略长——**可接受**，
比反过来"多次被拦后突然连爆"好。要精确修得改 `wakeEngine.js` 的结算顺序，风险大于收益，本期不做。

**另一个取舍**：闹钟轮询只在 `wakeBusy` 为假时开新的一场。如果一场私人时间正在跑（可能长达 10 分钟），
到点的闹钟会被推迟到那一场结束后的下一个 tick。**这是有意的**——两场并发会往同一个对话里插两张卡片。
若想更及时，只能缩短 `WAKE_SESSION_TIMEOUT_MS`，但那会误杀正常的长时间私人时间，不改。

## P0-4 用户发消息时 abort

`/chat-main/send`（`handleChatSend`，约 1017 行）和 `/chat-main/regenerate`（约 1186 行），
在 `lastChatActivityAt = Date.now();` 这一行**之后**紧跟：

```js
// 用户开口 = 打断正在跑的私人时间（2026-12 拍板 A：被打断的场次全丢）。
// abort 是同步廉价操作，放在持锁之前，不会和写锁打架。
if (activeWakeAbort) { try { activeWakeAbort.abort(); } catch (_) {} activeWakeAbort = null; }
```

`/chat-main/delete`（撤回）**不加**——撤回不是"用户开口"，而且它已经有自己的 `activeChatGens` 闸。

## P0-5 `withTimeout` 顺手 abort

`server.js` 约 1852 行的 `withTimeout`，超时后除了 reject 还要真的停掉后台那一轮
（现在只是放任它在后台跑）。改成：

```js
function withTimeout(promise, ms, label, controller) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      // 超时不只是"放弃等待"，还要真的把这一轮停掉——否则它会继续烧 token 直到自己跑完，
      // 而 activeWakeAbort 已经被 finally 清空，用户再发言也打不断它了。
      if (controller) { try { controller.abort(); } catch (_) {} }
      reject(new Error(label + ' 超过总时长上限 ' + ms + 'ms，强制放弃本次'));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
```

---

# P1：把断掉的闹钟接回来

目标：`[checklist: {... "at":"07:00"}]` 记下的提醒，到点真的会把它叫回来。

## P1-1 补一个能被写回的字段

`supabaseClient.js`，`updateChecklistItem`（约 175 行）里，
在 `if (fields.trigger_at !== undefined) {...}`（约 181 行）**之后**加一行：

```js
// 唤醒引擎认领到期的闹钟后要把它标成已提醒（2026-12）。这一行不能和上面那行合并——
// trigger_at 被改时 notified 必须回到 0（重新武装），而这一行是"我已经提醒过了"，
// 两者语义相反，写在一起会互相踩。
if (fields.notified != null) payload.notified = fields.notified ? 1 : 0;
```

## P1-2 `claim-alarms` 改成只读

`server.js` 约 1691 行，把：

```js
if (act === 'claim-alarms') {
  const rows = await getChecklist();
  const now = payload.nowMs || Date.now();
  const due = rows.filter(c => c.trigger_at != null && c.trigger_at <= now && !c.notified && !c.done);
  for (const c of due) await updateChecklistItem(c.id, { notified: 1 });
  return respondJson(res, 200, { data: due });
}
```

改成：

```js
if (act === 'claim-alarms') {
  // 🔧 2026-12：这里不再写 notified。原因：唤醒引擎现在是唯一的认领方，
  // 前端每 30 秒轮询一次，如果这里先把 notified 标成 1，引擎永远看不到这条闹钟——
  // 这正是"AI 答应了提醒却永远不提醒"的根因。这里退化成只读查询。
  const rows = await getChecklist();
  const now = payload.nowMs || Date.now();
  const due = rows.filter(c => c.trigger_at != null && c.trigger_at <= now && !c.notified && !c.done);
  return respondJson(res, 200, { data: due });
}
```

**已知副作用（不修，写进注释）**：前端 `index.html:9774` 会在本地内存里把这几项标成
`local.notified = 1`，只影响角标显示；下次加载会从服务端重新拉，不会持久化错乱。
真要消除角标闪烁得改前端那一行，但本批次约定不动前端，先放着。
**注意**：这一条不是"看起来不优雅"，是**必须验证的**——前端每 30 秒轮询一次，
若发现某条闹钟的 `notified` 迟迟不变，说明 `claim-alarms` 还在写库，引擎会被永久饿死。

## P1-3 `pickDueAlarm` + 认领

`server.js`，放在 `runWakeOnce` 和 `alarmTick` 上方（P0-3 那段代码里）：

```js
// 取最该提醒的那一条到期闹钟。多条同时到期只取最早的一条——
// 一次性把三条煮成一锅会得到一条"什么事都在里面"的混乱提示，不如让它一条一条说。
async function pickDueAlarm(nowMs = Date.now()) {
  try {
    const rows = await getChecklist();
    const due = rows
      .filter(c => c && c.trigger_at != null && Number(c.trigger_at) <= nowMs && !c.notified && !c.done)
      .sort((a, b) => Number(a.trigger_at) - Number(b.trigger_at));
    return due[0] || null;
  } catch (e) {
    console.warn('[wake-engine] 读取到期闹钟失败，本轮当作没有闹钟', e.message || e);
    return null;
  }
}
```

**认领时机**：在 `runWakeSpontaneous` 里，**跑完且没被中断**之后才标 `notified=1`
（紧跟在 P0-2 的总闸之后、`pushRecentUsage` 附近）：

```js
// 有来由的唤醒跑成功了才算"提醒送达"。失败/被打断都不标，下次还会来——
// 宁可重复提醒一次，也不要静默吞掉他拜托过的事。
if (trigger && trigger.kind === 'alarm' && trigger.alarm && trigger.alarm.id != null) {
  try {
    const r = await updateChecklistItem(trigger.alarm.id, { notified: 1 });
    if (r && r.error) console.warn('[wake-engine] 闹钟认领写入失败', r.error.message || r.error);
  } catch (e) {
    console.warn('[wake-engine] 闹钟认领写入失败', e.message || e);
  }
}
```

## P1-4 触发消息分叉

约 485–487 行的模板判断改成（以 `const WAKE_PROMPT_TEMPLATE_DEFAULT` 那一行为锚点，别认行号）：

```js
const WAKE_PROMPT_TEMPLATE_DEFAULT = '（唤醒装置把你叫醒了。{ago}）\n\n' + PRIVATE_TIME_HINT + '{tools_hint}';
// 🔧 有来由的唤醒（2026-12）：措辞完全不同——不是"你自己的时间"，而是"你答应过的事到点了"。
// 故意不写具体时间点（那是调度数值，不进 prompt），只写"你之前给这件事定了时间"。
const WAKE_PROMPT_TEMPLATE_ALARM = '（你之前给这件事定了时间，现在到点了。{ago}）\n\n【{alarm_body}】\n\n这件事你想说就说，不想说、觉得已经没必要了也可以不说——你自己判断。{tools_hint}';
const isAlarmWake = trigger && trigger.kind === 'alarm' && trigger.alarm;
const alarmBody = isAlarmWake ? String(trigger.alarm.body || '').trim() : '';
const wakePromptTemplate = isAlarmWake
  ? (cfg.wake_prompt_template_alarm && cfg.wake_prompt_template_alarm.trim()) || WAKE_PROMPT_TEMPLATE_ALARM
  : (cfg.wake_prompt_template && cfg.wake_prompt_template.trim()) || WAKE_PROMPT_TEMPLATE_DEFAULT;
const triggerText = wakePromptTemplate
  .replace(/\{ago\}/g, agoLine)
  .replace(/\{tools_hint\}/g, toolsHintLine)
  .replace(/\{alarm_body\}/g, alarmBody);
```

`cfg.wake_prompt_template_alarm` 是**可选**的（设置页暂时不加控件，留一个走 `ai_config` 的后门即可；
这一列不存在时 `cfg.wake_prompt_template_alarm` 是 `undefined`，`||` 会回落到内置模板，不会报错）。

**别动的东西**：`systemBlocks` 一个字都不改，历史消息组装一个字都不改——缓存前缀必须和主聊天保持一致。
只换最后那条触发消息的文本，它本来就不进缓存前缀。

**卡片形态**：`wake_session` 消息结构不变（前端 `buildWakeSessionCard` 不动）。
可选加一个 `wakeTrigger: 'alarm'` 字段做将来区分，但不改前端渲染逻辑。

---

# P2：让模型自己承诺时间

目标：聊天时它说"半小时后我再来问你"，能真的做到。

## P2-1 新工具 `remind_me`

`toolsRegistry.js`，加进 `TOOLS_REGISTRY` 数组（建议放第一个，跟 `search_web` 平级——
它是"能力"不是"玩具"）：

```js
{
  name: 'remind_me',
  description: '给自己定一个时间点，到点后你会被叫回来提醒 ao。适合"半小时后问问他那件事办得怎么样""晚上九点提醒他吃药"这类你真想记住的事。不是待办清单，是"到点回来提一句"，别滥用。',
  inputSchema: {
    type: 'object',
    properties: {
      note: { type: 'string', description: '到点要提的那件事，写成你到时候能看懂的一句话' },
      in_minutes: { type: 'number', description: '多少分钟后提醒，5–1440' },
      at: { type: 'string', description: '具体时刻，HH:MM 格式（当天或明天，自动取下一个）。跟 in_minutes 二选一，同时给以 at 为准' }
    },
    required: ['note']
  },
  execute: async (args) => {
    const note = String((args && args.note) || '').trim();
    if (!note) return '没写要提醒什么，定不了。';
    const triggerAt = resolveRemindAt(args);
    if (triggerAt == null) return '时间没给对：要么给 in_minutes（5–1440），要么给 at（HH:MM）。';
    const { data, error } = await addChecklistItem({ body: note, trigger_at: triggerAt, created_by: 'assistant' });
    if (error) return '定时失败：' + (error.message || error);
    const mins = Math.round((triggerAt - Date.now()) / 60000);
    return `定了。大约 ${mins} 分钟后（${new Date(triggerAt).toLocaleString('zh-CN')}）会回来提这件事。`;
  }
}
```

文件顶部 import 补上 `addChecklistItem`：

```js
import { getAiConfig, addChecklistItem } from './supabaseClient.js';
```

## P2-2 `resolveRemindAt`

`toolsRegistry.js` 里加（语义跟前端 `index.html:9871 resolveTriggerAt` 对齐，但只支持这两种写法）：

```js
// at 的时区语义跟前端一致：本地时区，若今天这个点已过就取明天。
function resolveRemindAt(args) {
  const now = Date.now();
  if (typeof args.at === 'string') {
    const m = args.at.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (m) {
      const hh = +m[1], mm = +m[2];
      if (hh < 24 && mm < 60) {
        const d = new Date(); d.setHours(hh, mm, 0, 0);
        if (d.getTime() <= now) d.setDate(d.getDate() + 1);
        return d.getTime();
      }
    }
    return null;
  }
  const n = Number(args.in_minutes);
  if (!Number.isFinite(n) || n < 5 || n > 1440) return null;
  return now + Math.round(n) * 60000;
}
```

## P2-3 提示词里告诉它有这件事（可选，建议做）

`server.js` 的 `PRIVATE_TIME_HINT` **不要改**（它是逐字节共享、动一次全场重写缓存）。
改 `PENPAL_TOOLS_HINT` 那一族也不行（同样是共享块）。

正确做法：在 `remind_me` 工具的 `description` 里说清楚就够了（工具描述本来就会进 tools 数组）。
如果确实想在文字里提一句，只能加在**触发消息**里（不进缓存前缀），例如
`WAKE_PROMPT_TEMPLATE_DEFAULT` 末尾追加"（想到什么该记的、该过后提醒的，你有 remind_me 可以用）"。
加不加由执行者按 token 成本自行判断，默认**加**。

---

# 验证清单

改完、`node --check` 全部通过、重启之后逐条做：

1. **锁没死**：本机 curl `POST /chat-main/delete`，body `{"id":"__probe__"}`，
   毫秒级返回"消息不存在"类错误（挂起 = 锁死了，立刻回滚）。
2. **P0 静默门槛**：主动发一条消息，看 `server.log` 在接下来 15 分钟内
   **不应**出现 `[wake-engine] 私人时间结束`；应出现 `本轮不醒：user_active（用户 N 分钟前说过话）`。
3. **P0 让位**：等一场私人时间开始（或临时把 `WAKE_DEDUP_MS` 调 0 + `LAMBDA0` 临时调大逼出一次，
   **测完必须改回**），在它跑到一半时发一条消息，确认：
   - 日志出现 `私人时间被用户发言打断，本轮全部丢弃`
   - 聊天流里**没有**新增 `wake_session` 卡片
   - 手机**没有**收到推送
   - `wake_sessions.json` **没有**新增行
4. **P1 闹钟**：在清单里手动加一条 `trigger_at = 现在 + 2 分钟` 的项（或让 AI 用 `[checklist: ...]`
   加），等到点，确认：
   - 日志出现 `闹钟到点：…` 和一次以闹钟为来由的唤醒
   - **从 `trigger_at` 到实际触发不超过 90 秒**（独立轮询 60 秒一次 + 一轮查询耗时）。
     若拖到几分钟以上，说明闹钟还被关在概率引擎的 tick 里，**P1 等于没做，立刻回头检查 P0-3**
   - 卡片出现在聊天流里，措辞是"你之前给这件事定了时间"而**不是**"唤醒装置把你叫醒了"
   - 该项 `notified` 变成 1，之后不再重复触发
   - 若中途用户发言打断 → 该项 `notified` **保持 0**，下一轮还会来
5. **P1 不受两道门限制（这条最容易被"改回去"，必测）**：
   - 刚跟用户聊完不到 15 分钟时定的闹钟，到点**照样响**（静默门槛不挡闹钟）
   - 凌晨 03:00 到点的闹钟**照样响**（`QUIET_HOURS` 不挡闹钟）
   - 两条闹钟相隔 2 分钟：第一条响完，第二条**在它自己的点响**（去重窗口不挡闹钟）
   测法：把系统时间/触发时间设到对应区间，或直接把 `WAKE_SILENCE_GATE_MS` 临时调到极大
   验证闹钟仍然穿透。**测完改回**。
6. **P2 工具**：主聊天里让它"十分钟后提醒我喝水"，确认 `checklist` 表多了一行
   `trigger_at ≈ now+10min`、`created_by = assistant`，然后按第 4 条验证到点唤醒。
7. **缓存没坏**：第二次醒来后看 `server.log` 里的 usage，`cache_read` 应明显大于 0。
   若变成 0，说明有人动了 `systemBlocks`/tools 顺序，立刻比对 `buildChatContextForRequest`
   与 `runWakeSpontaneous` 的组装顺序。
8. **回归**：正常聊天收发、撤回、重投各走一遍，确认和改动前一致。
   特别确认 `remind_me` 这个新工具**没有**混进主聊天的 tools 数组顺序变化之外的地方——
   它是新增的一个对象，加在 `TOOLS_REGISTRY` 里会改变 tools 数组的字节，
   这会让所有路径的缓存**一次性重建一次**（正常现象，只需发生一次）。

# 回滚

所有 `.bak_*` 复制回原名，`sudo -n systemctl restart garden-agent`。
P2 是纯新增文件内容（`toolsRegistry.js` 多一个对象），回滚只需删掉那个对象和 import。
`supabaseClient.js` 的 `notified` 那一行是纯增量，即使不回滚也不影响任何现有行为。

# 交付报告要求

备份文件名、每处改动的 diff 要点、`node --check` 结果、重启与锁探测结果、
第 2–8 条的实测日志片段（原样贴，不要转述）、以及 P1-2 那个"前端角标可能闪烁"的副作用
是否在实测中观察到。前端不自行测试、不自行开浏览器。
