# 1.4.1 前台项目计时与 Agent 兼容性

2026-12-24 验证。时间以原始记录的毫秒值为准。测试只使用新建配置、测试工作区和虚构文件。没有向模型提交消息，没有使用 AI 服务账号。

## 漏记复现

| 同一组输入 | 1.4.0 | 1.4.1 | 应计 |
| --- | ---: | ---: | ---: |
| 仅聊天标签、终端标签和无编辑器，各 20 秒 | 0 秒 | 60 秒 | 60 秒 |
| 前台独立 Agent 页面连续 10 分钟，无代码输入 | 0 分钟 | 10 分钟 | 10 分钟 |
| 8 小时模拟工作日 | 3 小时 25 分 | 6 小时 40 分 | 6 小时 40 分 |

以上是固定时钟驱动的宿主事件回放，不能据此推算个人历史差额。8 小时用例包含 175 分钟普通文件、30 分钟保留文件的侧栏、30 分钟差异视图、105 分钟独立 Agent 页、20 分钟终端标签、40 分钟无代码编辑器、70 分钟窗口失焦和 10 分钟 Dashboard。最后两项排除。新增 195 分钟里，30 分钟来自差异视图，165 分钟是非文件用时。用 `node --test --test-name-pattern=eight-hour test/lifecycle.test.js` 可复现本版结果。

1.4.0 在活动标签不是文本或没有活动代码编辑器时返回空目标，随后跳过这段时间。某些侧栏仍保留文本标签，原本就计入文件。1.4.1 根据标签类型选取文件或工作区，监听窗口、标签、标签组和目录变化，每 10 秒复核。同一时刻只走一个计时器。后台文件变更不抢占项目。插件不需要访问第三方 Agent 的数据或依赖其私有接口。

其他可能造成差异的因素如下。

- 状态栏每 10 秒刷新，向下取整到分钟。表格显示到秒，JSON 保存毫秒。默认 5 分钟阈值影响编辑器活跃时间，不限制项目实际用时。
- 工作区无法确定、Dashboard 仍是活动页、窗口失焦、主机休眠或单次采样间隔超过 30 秒时可能不计。若漏掉了窗口失焦事件且在下一次轮询发现失焦，放弃无法确认的那段。系统没有发出失焦事件且 IDE 始终在前台时，无法区分人已离开和静止阅读。
- 单根工作区允许没有任何文件。多根工作区在首次明确项目之前不猜测。工作区外的单个文件仅记录自身。侧栏不改变活动文件时，总时间正确，但文件明细可能包含侧栏停留，不能把“非文件用时”直接当作 AI 总时长。
- 强制退出可能损失最后一次落盘后的变化。写入失败会提示并重试，单条记录损坏不会再使同批有效记录一并消失。历史没有记录的部分无法准确还原。

## 真实宿主与扩展

使用 [Agent 测试流水线](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540501060)。VS Code 版本为 1.151.1。Kiro IDE Linux 使用官方 1.7.76，内置 `kiro.kiroAgent` 1.1.1565。读取独立配置的实际落盘记录，只取采样区间内的重叠毫秒。短时测量用于检查事件切换和时间归属，长时稳定性另用固定时钟覆盖。

| 环境 | 观察到的界面与输入 | 计时结果 |
| --- | --- | --- |
| [Kiro IDE 1.7.61 · Windows](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51541209758/job/159290332698) | 内置 Agent 1.1.1534。真实输入框中英文草稿、无文件、会话移入编辑区并右侧分屏 | 侧栏草稿 2,383 ms，分屏 1,901 ms，全部计给项目，文件 0 ms |
| [Kiro IDE 1.7.76 · Windows](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51541209758/job/159290332091) | 内置 Agent 1.1.1565。相同操作，未发送草稿 | 侧栏草稿 2,485 ms，分屏 1,900 ms，全部计给项目，文件 0 ms |
| [Kiro IDE · Linux](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540501060/job/159287999705) | 关闭代码文件，在真实 Agent 输入框写入、核对并清空中英文草稿，未发送 | 2,501 ms 全部计给项目，文件 0 ms |
| Kiro IDE · Linux 分屏 | 将会话移入编辑区，再移至右侧编辑组。活动页为 `kiro.views.agentChat` | 1,900 ms 全部计给项目，文件 0 ms |
| Kiro IDE · Linux 窗口切换 | 外部 X11 应用实际获取焦点，再切回 | 后台 2,600 ms 计入 0 ms，返回后正常累计 |
| [Kiro for VS Code 1.7.76 · Windows](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540501060/job/159288000081) | 激活插件并调用聊天侧栏，确认可见登录控件。未打开登录后的会话标签 | 保留文件 1,911 ms、无文件 1,906 ms，均与实测相同 |
| [Kiro for VS Code 1.7.76 · Linux](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540501060/job/159288000128) | 观察到登录界面，实际切换到外部应用、返回 IDE | 保留文件 1,902 ms、无文件 1,899 ms，均完整计入。切出 2,600 ms 计入 0 ms |
| [Kiro for VS Code 1.7.76 · macOS Intel](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51542441150/job/159294371669) | 侧栏可见登录控件，登录后独立会话未测 | 保留文件、关闭所有文件各 1,902 ms，均完整计入 |
| [Remote SSH · Linux 连接 Linux](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540154590/job/159286865683) | Microsoft Remote - SSH 0.128.0 连接隔离容器，读取远端专有文件，确认远端安装 Kiro 1.7.76，调用 `kiroAgent.chatView.focus`。本地 UI 扩展读取真实远端项目 URI | 无代码编辑器时 2,500 ms 计入该远端项目，另有 9,297 ms 独立 Webview 前台记录。未验证远端登录或发消息 |
| Codex 26.51218.51550 · Linux | 登录前侧栏、关闭全部文件、独立自定义编辑器 | 三段均与实测相同 |
| Claude Code 2.1.358 · Linux | 侧栏、有无文件、独立 Webview | 三段均与实测相同 |
| Cline 4.1.30 · Linux | 侧栏，有文件和无文件两种状态 | 两段均与实测相同 |
| VS Code 内置聊天 · Linux | 原生聊天面板和 Chat 编辑器，未验证 Copilot 账号 | 三段均与实测相同 |

没有验证登录后的网络对话、模型推理或外部终端。Remote SSH 使用真实 SSH 协议和同机容器，未覆盖跨机器网络波动或 Windows 客户端连接 Linux。仅测试脚本在临时桌面上检查界面并操作合成草稿。发布包不含这些脚本。

## 其他回归

- [跨平台回归](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540500817) 在 [Windows](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540500817/job/159288003983)、[Linux](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540500817/job/159288004299) 和 [macOS Intel](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51542441150/job/159294371669) 各通过 141 项、0 跳过，同时通过 Chromium 测试。由于 ARM 宿主容量不足，macOS 最终验证使用独立 Intel 任务。Agent 测试中因账号而无法打开的界面单列，不包含在 141 项中。
- Linux 本地 Node 24.24.0 下分别按上海和纽约时区执行，各 141 项通过、0 跳过。覆盖率报告的行覆盖率 99.81%，分支覆盖率 94.15%。另外本地对 25 组共 100,000 个伪随机区间核对，含工作区切换、后台、跨日、过长间隔和分批保存，文件与项目合计、时间线和预期毫秒值一致。
- [VS Code Linux 宿主](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/actions/runs/51540500817/job/159288004299)另外验证程序化编辑、删除与保存。每段均等待定时写入，分别观察到编辑器 9,595 ms、离线 Webview 9,661 ms、集成终端 9,694 ms、Dashboard 连续打开 11 秒计入 0 ms、返回文件 8,435 ms。实际使用的窗口与数据目录均独立。
- Chromium 覆盖四种主题和 320 至 1,440 像素的八档宽度，包含展开非文件用时行与四列对齐。验证本地 VSIX 从 1.4.0 升级至 1.4.1。发布包只带运行时代码、元数据、图标和说明。
- 测试代码在 `test/lifecycle.test.js`、`test/project-time.test.js`、`test/integration.cjs`、`test/agents.cjs`、`test/remote.cjs`。可在 Actions 中手动运行 Agent compatibility、Kiro IDE on Windows 和 Remote SSH smoke，使用独立测试环境。

---

# 1.4.0 紧凑表格与性能验证

2026-12-24 在 Linux x64、Node 24.24.0 和 Chromium 158 环境验证。

- `npm run test:coverage` 通过 122 项测试。覆盖跨日期、回拨、窗口切换、慢写、异常恢复、缓存失效、分批持久化、流式导出和旧数据兼容。
- 浏览器检查 320、360、380、412、540、760、940、1440 像素宽度。表头、项目、文件和合计保持四列对齐，指定样例无需横向滚动。标准字号项目行 32 px、文件行 29 px、时间线卡片 44 px。
- 回归样例中，面板打开后连续 6 次无变化轮询，保存 0 次、重复推送 0 次。其他窗口新增记录及别名变化会在下一轮刷新。
- 以 1.3.0 的提交 `60ac7e6` 为基线，在相同输入上比较新旧完整汇总和时间线，逐项断言相同。合成负载为单个项目、单个半小时、5,000 个文件、10,000 条记录。交错执行，预热两次，取 7 次中位数。

| 计算 | 1.3.0 | 1.4.0 |
| --- | ---: | ---: |
| 项目与文件汇总 | 223.533 ms | 20.773 ms |
| 完整时间线 | 302.620 ms | 6.335 ms |
| 面板使用的时间线 | 302.620 ms | 6.941 ms |

上述数字只测算聚合函数，不含磁盘、扩展启动、跨进程消息和绘制耗时。不同项目分布与机器负载会改变绝对耗时。将 1.3.0 的源码放在相邻目录后可运行 `node scripts/benchmark.cjs ../baseline` 复现。

以下为旧版本记录，不代表本版实机测试。

---

# 1.2.0 发布验证 — 2026-11-24

以下为 1.2.0 的历史验证记录，短时过滤已在后续评审版本移除。当时按用户选定的 B 方案实现半小时分组时间线，补齐四列卡片、横向滚动和可配置短事件过滤，并包含前两轮同名合并、原始导出、Jira/填报列移除及 Windows 写入重试。

- `npm run test:coverage`：**98 个测试节点通过，0 失败**。`src/timeline.js` 和 `src/export.js` 的行、分支、函数覆盖率均为 100%。该覆盖率不等同于穷尽所有系统或用户操作。
- 时间逻辑回归：默认 2 分钟、恰好 2 分钟保留、零阈值及零时长、浮点阈值、非法阈值、按实际停留过滤而非跨段片长/项目全天合计、半小时边界、跨段事件标记和身份、稳定排序、异常长记录范围限制、夏令时回拨/跳时。
- 配置回归：时间线输入写入并刷新、已有 workspace 覆盖时更新有效作用域、非法输入拒绝、设置写入失败报错；筛选不修改表格汇总或 JSON 原始导出。
- 真实 Chrome 几何回归：1/2/3/4 张时同排等宽，7 张时视口只容纳 4 张，横向滚动可以查看其余卡片；所有卡片固定 156px 高，展开明细不改变高度；刷新后保留滚动位置；412px 窄屏变为单列且不撑宽页面。
- 回归继续覆盖表格、导出按钮、文本转义、四种 VS Code 主题的日期控件和 CSP。截图在本地 `review/1.2.0/`，使用演示数据，不上传仓库。
- 真实 macOS VS Code 1.137.0 独立宿主：激活、临时插入/删除持久化、程序化内容变化不会变成键盘活动、保存事件已验证。前台计时仍需解锁并保持聚焦，测试结果明确标为 skipped。Windows 文件锁由故障注入覆盖，尚无 Windows 原生锁定验收。
- 测试中遇到的 JSDOM 跨 realm 对象原型差异已修正为序列化后的消息内容断言；没有放宽业务断言。

复现：`npm ci`、`npm run test:coverage`、`npx playwright install chromium`、`npm run test:browser`、`npm run test:host`。Node 版本与隔离宿主运行说明见 README。发布包由 `npx vsce package --no-dependencies` 生成，并在独立 VS Code 扩展目录安装验证。

以下为开发过程及旧版本的历史测试结果，当前版本以上述 1.2.0 结果为准。

---

# 原始导出与 Jira 移除 — 2026-11-24（待发布）

`npm run test:coverage`：**85 个测试节点通过，0 失败**。新增 `src/export.js` 行覆盖率 100%、分支覆盖率 96%。本轮在 1.1.0 本地提交基础上完成，时间线新布局仍处于设计评审。

新增/更新回归：当前日期与全部历史 JSON 导出、原始字段及计量单位保留、旧指标不补零、历史 Jira 配置保留但不展示、当前日期元数据范围限制、未落盘记录与已保存记录去重、异步读取期间快照稳定、同 ID 不同日期不误合并、空日期、取消范围/保存对话框、并发点击只导出一次、源数据 EPERM 时保留内存数据、目标 ENOSPC 报错并可重试、损坏记录告警和原件保留、无权限及配置损坏不能误报成功、日期目录过滤，以及删除 Jira 和填报列后的 UI。

真实 Chrome 浏览器回归通过：导出按钮可见，表格及时间线不再显示 Jira，412px 窄屏布局无页面溢出，表格内部可滚动，主题与 CSP 无异常。导出保存对话框与 VS Code 文件 API 通过模拟对象连接真实临时文件系统验证；本轮没有另外完成原生保存对话框的人工操作验收。

设计图与可复现 HTML/CSS 在本地 `review/timeline-design/`：A 连续时间块、B 半小时分组卡片、C 项目分栏。三图均为设计提案和示例数据，非已上线时间线截图。正式时间线布局将在用户选定方案后实现。

---

# 1.1.0 回归验证 — 2026-11-24

本轮先从 GitHub 拉取并核对 `main`，基线提交 `63d1b1d`。使用 Node 24 执行 `npm run test:coverage`：**71 个测试节点通过，0 失败**（含 1 个父测试分组）。`src/core.js`、`src/storage.js`、`src/extension.js` 行覆盖率均为 100%；分支分别为 97.89%、95.95%、89.63%。这不等于穷尽所有平台行为，也不包含 Webview 渲染覆盖率。

## 问题与自动化用例对应

| 问题 / 风险 | 回归验证 |
| --- | --- |
| 相同名字、不同本地/远程路径重复显示 | `workload.test.js`：同名自动合并、别名优先、区分大小写、用时求和、文件 URI 保留、同一 URI 去重 |
| 不同 Jira 任务被合并时静默丢失 | `workload.test.js`、`lifecycle.test.js`、`ui.test.js`：冲突任务可见，重命名及关联应用整组，重启后保留 |
| cherry-pick 式整段替换被当作手工劳动 | `workload.test.js`：文档变更与键盘活动独立，整段替换不延长活跃时间；粘贴、多光标、格式化、撤销/重做不会按字符数量增加键盘指标 |
| 键盘、鼠标、命令及后台事件混淆 | `lifecycle.test.js`：只统计当前前台编辑器的 Keyboard / Mouse 事件；不统计 Command、未知来源、其他编辑器或失焦后的键盘事件 |
| 旧记录缺少新字段 | `storage.test.js`、`workload.test.js`、`ui.test.js`：兼容旧 JSON，拒绝非法新计数，旧值显示未知，混合记录标记部分统计 |
| Windows `EPERM: operation not permitted, rename ...tmp -> ...json` | `storage.test.js`：短暂锁定后成功、退避间隔、七次尝试后失败、旧 JSON 完整保留、临时文件清理、同目标排队、后续重试恢复 |
| 其他文件错误及更新丢失 | `storage.test.js`：EACCES/EBUSY 可恢复，ENOSPC/ENOENT 不误重试；`lifecycle.test.js`：失败去重提示、内存数据可见、恢复后只保存一次、慢写时新事件不丢 |
| 表格与时间线展开状态键冲突 | `ui.test.js`：项目与行使用相同原始 ID 时分别保持自己的展开状态 |
| Node 22.14 加载 undici 报 `createZstdDecompress.bind` 错误 | `runtime.test.js`：版本边界与 zstd API 预检，先输出明确环境要求；使用临时 Node 24 完成验证 |
| Playwright 默认 headless-shell 未安装 | `runtime.test.js`：缺少浏览器时给出安装命令；支持 CHROMIUM_PATH，使用普通 Chromium 的 headless 模式 |
| 沙箱阻止 Chrome 启动，SIGABRT / kill EPERM | `runtime.test.js`：启动失败必须报错，不把它当成 UI 验证通过；本轮在允许启动浏览器的环境重新执行通过 |
| VS Code `listen EINVAL` | `runtime.test.js`：过长 Unix IPC 配置路径预检；`npm run test:host` 使用 /tmp 短路径独立配置，不使用项目长路径作为 user-data-dir |

## 浏览器与真实宿主

- 真实 Chrome 的 `npm run test:browser` 通过：同名合并及两条完整文件路径、独立工作量列、移除填报工时、表格/时间线切换、412px 表格内部滚动、空状态、四种 VS Code 原生控件主题；无脚本或 CSP 错误。截图保存在本地 `review/1.1.0/`，使用演示数据，不上传仓库。
- macOS VS Code 1.137.0 独立扩展宿主通过：临时插入及删除各 9 个字符持久化；2 个程序化内容事件的键盘活动为 0；保存事件为 1。`npm run test:host` 启动器也已实际执行通过。原始结果在本地 `review/1.1.0/host-runner-result.json`。
- **未确认项**：前台计时需要解锁桌面并保持测试窗口聚焦，宿主结果明确标记 skipped；Windows 的真实文件锁与真实键盘输入法、Remote SSH 尚未实机验收。Windows 错误在本轮通过注入 Node 文件系统错误码覆盖，不能等同于 Windows 实机验证。
- 新增 GitHub Actions：Ubuntu、Windows、macOS 的 Node 回归及 Playwright 浏览器测试。CI 运行状态应以对应提交的 GitHub Actions 结果为准。

## 复现

```sh
npm ci
npm run test:coverage
npx playwright install chromium
npm run test:browser
npm run test:host
npx vsce package --no-dependencies
```

Node 版本要求见 README；真实宿主测试需安装 VS Code，必要时用 `VSCODE_PATH` 指定入口，Windows 指向 `Code.exe`。使用单独临时配置，不读取日常用户记录。测试配置和报告保留以便排查，退出测试应用后可自行移除。只有确认桌面解锁并保持前台时才设置 `DASHBOARD_TEST_UNLOCKED=1`。

---

以下为旧版历史验证记录，统计口径和版本范围以其标题为准。

# 0.2.0 状态栏功能验证

51 个自动化测试节点通过，0 失败。新增状态栏用例覆盖右侧位置与零值、多个项目当天停留时间合计、历史日期切换、当前会话去重、其他窗口数据、重启恢复、本地午夜切换、乱序读取及错误提示。

本机 VS Code 已确认状态项位于 `right-items`，实际显示 `</> 1 h 17 m`，与当天磁盘记录合计一致；点击可打开报表，切换历史日期不改变今天累计值。使用独立测试数据，截图仅保存在本地。

统计口径为今天累计实际停留时间（dwell），按整分钟向下取整，格式 `</> x h x m`，每 10 秒更新。与本轮功能无关的锁屏前台验收边界仍适用。

---

# 0.1.2 本机验收 — 2026-11-24

本机 macOS VS Code 1.137.0 真实扩展宿主已验证未保存新增/删除持久化；重命名、任务关联、日期切换、明暗主题和窄屏界面已截图。用户保持锁屏，宿主 focus 信号不能证明真实桌面前台状态，因此前台文件计时与失焦停表仍待解锁验证。

45 个自动化测试节点通过；后端行覆盖率 100%、分支 93.72%、函数 95.16%。真实 Chromium 回归验证四种原生日期控件主题、表格/时间线、412px 布局及空状态，无脚本/CSP 错误。0.1.2 VSIX 已在独立目录安装核验。

按用户要求，仅提交代码和开发文档；10 张实机截图及原始结果保留本地，不上传仓库。Windows、Remote SSH、长时间空闲和休眠未做本轮实机验收。以下 0.1.1/0.1.0 内容是历史记录。

---

# 0.1.1 自动化测试报告

执行：`npm run test:coverage`
结果：45 个测试节点通过（含 1 个父测试分组，44 个叶子用例），0 失败。
后端覆盖率：行 100%，分支 93.25%，函数 95.16%。覆盖率仅指 src/core.js、src/storage.js、src/extension.js；不把 JSDOM 中的 Webview 脚本计入这一百分比。

新增验证包括：20 个窗口并发保存、重启读取、保存失败不覆盖旧文件、损坏数据保留与告警、别名/任务并发写入、旧版配置兼容、时间回拨、夏令时、2000 次随机焦点与文件切换的总时长守恒、后台 10000 次编辑聚合、撤销重做、取整秒级边界、日期输入校验、真正 deactivate/activate 生命周期、慢写入时不丢新事件、关闭页面期间读取、乱序日期响应、跨日清理保留完整旧记录、页面恢复状态异常及文本转义。

测试的边界：VS Code API 使用模拟对象，文件系统是真实临时目录；JSDOM 执行实际页面脚本，但不验证真实浏览器渲染、CSP 或 Windows API。原生运行环境限制未解除，不宣称桌面端验收通过。

---
以下为 0.1.0 的环境记录及手工验收清单：

# Test report — 2026-11-24

## Automated coverage

Node test runner covers incremental edits including insert/delete before save and undo metadata; focus/file transitions; idle cap; long host gaps; local midnight splitting; task-level half-hour rounding; distinct absolute paths and project aliases; 100,000 edits aggregating to one session; extension event wiring and atomic disk persistence using a mocked VS Code API; actual Webview JavaScript table/timeline switching, full paths, rename/task messages, date navigation, empty state and HTML escaping using JSDOM.

The 100,000-edit core loop took about 57–71 ms in this environment. This is a synthetic core microbenchmark, not an end-to-end latency or CPU guarantee.

Official VS Code CLI successfully installed the generated VSIX in an isolated extension directory.

## Real runtime attempt

Downloaded official stable VS Code Linux x64. Attempted running the extension-host test in test/integration.cjs with an isolated user profile. Electron exited with status 133; environment blocks local Unix sockets. Chromium also failed before page creation with `socket() failed: Operation not permitted`. Therefore desktop UI screenshots and actual extension-host integration are NOT verified. No generated mockup is represented as an implementation screenshot.

## Manual acceptance on user machine

1. Install VSIX; open a folder and a text file. Insert a distinctive string, delete it before save, open Dashboard. Both added and deleted totals must increase.
2. Expand project; verify full absolute file path. Rename project, reload VS Code and confirm alias/history remain.
3. Set a Task/SubTask; check daily task rounding. Different project rows sharing a task show the combined rounded value once.
4. Switch table/timeline and dates. Verify light/dark theme adaptation and long path wrapping.
5. Switch away from VS Code, return; verify absence is excluded. Leave file foreground idle; dwell continues and active time caps at configured threshold.
6. Restart and verify persistence. Force-kill may lose the last unflushed 10-second batch.

## Known boundaries

Windows and Remote SSH runtime are untested. Task assignment is per project and applies to history; per-session task assignment is not implemented. No Jira server validation. Foreground dwell is a reference for worklogs, not approved billable time. No terminal/webview/custom-editor time, cross-device sync, or file rename history migration. No application screenshot is available from this environment.

## 项目卡片设计评审（2026-11-24）

- 100 项自动化测试通过，源文件行覆盖率 100%；Chromium 实际布局验证通过。
- 新增/更新：同名多文件先聚合后过滤、别名与表格一致、同一文件合并、跨半小时用时与活跃时长分摊不重复、夏令时边界、原始数据不变。
- 全部历史单按钮导出：不再调用范围选择器；切换历史日期仍包含所有日期；取消保存、并发点击、损坏记录、EPERM 未落盘记录与目标 ENOSPC 均有回归。
- 验证每排 1/2/3/4 等宽、固定 132px 高、超出横向滚动、滚动位置恢复、展开文件不改变卡片高度、412px 窄窗口与主题兼容。
- 评审截图由实际 HTML 页面配合示例记录渲染，保存在本地 `review/project-design/`，不包含用户原始统计。

## 空闲卡片与项目详情评审（2026-11-24）

- 104 项自动化测试通过，Chromium 页面回归通过。
- 移除短时过滤逻辑、UI、消息处理和扩展配置；旧设置不影响显示，活跃时间的 `dashboard.idleMinutes` 保留。
- 回归覆盖全部短项目和零停留项目、空闲扣除所有项目实际用时、零/负空闲不显示、浮点尾差、中间空时段、空日期、夏令时与跨时段分摊。
- 黄色空闲只存在于时间线模型中，不进入原始记录、表格汇总或导出。导出仍为全部历史单按钮。
- 项目详情按所选半小时时段展示汇总和完整文件路径；验证 Windows 路径文件名、内容转义、名为空闲的正常项目、收起与焦点恢复、四列等宽、滚动和窄窗口布局。
- 本轮遇到浏览器刷新位置检查超时：8 张卡片时，固定等待 400ms 可能读到仍在动画中的偏移量。回归改为等滚动事件稳定后再验证刷新位置，未放宽误差范围；检查已通过。
- 生成截图时的临时 Python 命令出现非 UTF-8 源码错误，改用补丁工具写入文档后完成；这属于执行工具链错误，不是扩展运行时错误。
- 实际页面与示例数据截图位于本地 `review/idle-design/`。历史验证条目仅记录当时行为，不代表当前仍有短时过滤。

## 详情位置修正（2026-11-24）

- 按用户澄清，项目详情仅位于项目表格中的展开行，统计范围为所选日期的整个项目；移除时间线卡片的详情按钮、展开状态及相关处理。
- 文件明细保留完整路径、实际/活跃用时、文档变更、字符增删、键盘活动、保存、鼠标、换行及撤销/重做指标。展开和收起继续使用项目行左侧箭头。
- 104 项自动化测试及 Chromium 页面测试通过；新增位置断言：时间线点击卡片不会产生详情，表格按全天合并同一文件，切换标签不把明细带入时间线，收起后焦点回到对应箭头。
- 截图位于 `review/table-detail-design/`；此前 `review/idle-design/` 的内嵌时间线详情截图已被本版替代。
