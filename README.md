# 工时记录 · Work Hours Tracker

在 VS Code 和 Kiro 里按项目自动计时，包含阅读代码、AI 对话和终端操作。数据只保存在本机。

[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=YuanhaoLiu.dashboard-simple-code-time-tracker) · [Open VSX](https://open-vsx.org/extension/YuanhaoLiu/dashboard-simple-code-time-tracker) · [下载 VSIX](https://github.com/FarmerJohnLYH/dashboard-codetime-tracker/releases/latest) · [English](docs/README.en.md)

## 怎么用

1. **打开项目文件夹**，自动开始计时。多根工作区先打开目标项目里的一个文件。
2. **点击右下角的时间** ![状态栏显示今天累计 1 小时 17 分钟](docs/images/status-bar.png) 打开报表。也可以在命令面板搜索 `工时记录: 打开报表`。
3. **选日期，点项目名**展开文件明细。右上角的 **导出** 可保存全部历史记录为 JSON。

### 表格 · 时间花在哪个项目

下图中，音频引擎的 57 分钟包含两个文件的 49 分钟和 8 分钟非文件用时。侧栏保留活动文件时，对话时间可能计在该文件下。

![展开音频引擎，查看非文件用时、文件用时、字符增删和键盘活动](docs/images/dashboard-table.png)

### 时间线 · 哪些时段在工作

每行半小时。绿色是项目用时，黄色是该时段未计入项目的时间。

![从 9 点到 10 点半，两个项目共计 77 分钟，剩余 13 分钟未计入项目](docs/images/dashboard-timeline.png)

切出 IDE 或查看报表时暂停。IDE 一直在前台时，静止阅读、等待回复或离开未锁屏都可能继续计时。
