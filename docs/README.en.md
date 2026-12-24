# Work Hours Tracker

Track project time in VS Code and Kiro, including reading code, chatting with an AI agent and using the integrated terminal. Records stay on your machine.

[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=YuanhaoLiu.dashboard-simple-code-time-tracker) · [Open VSX](https://open-vsx.org/extension/YuanhaoLiu/dashboard-simple-code-time-tracker) · [中文](../README.md)

## How to use

1. **Open a folder.** Tracking starts automatically. For a multi-root workspace, open a file in the project you want to track first.
2. **Click today's time** ![Status bar showing one hour and 17 minutes](images/status-bar.png) in the lower right, or run `Work Hours Tracker: Open Report`.
3. **Choose a date** and click a project to see its files. Use **导出** in the top right to export all days as JSON.

### Table (表格)

The 57 minutes below include 49 minutes in files and 8 minutes with no file selected. If a sidebar keeps a file active, its time may appear under that file.

![Project and file time, characters changed and keyboard activity](images/dashboard-table.png)

### Timeline (时间线)

Each row covers 30 minutes. Green shows project time. Yellow shows time outside the recorded projects.

![Two projects account for 77 minutes between 09:00 and 10:30](images/dashboard-timeline.png)

Tracking pauses when the IDE loses focus or the report is active. Time can continue accumulating if you leave the IDE in the foreground while away.
