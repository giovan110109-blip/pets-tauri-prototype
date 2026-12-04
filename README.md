# 醒酒器桌宠 · Tauri 实验版

这里是 Tauri 桌面实验分支，不是正式版发布渠道。角色、动作、聊天及各平台验收状态见 [验收清单](tauri-prototype/feature-parity.md)。

在仓库根目录执行：

```sh
npm ci           # 首次安装或依赖变更
npm start        # 启动当前机器的开发版
npm run check    # 只编译检查，不启动
```

打包命令：

- **Mac**：`npm run pack:mac`，输出 DMG。
- **Windows 包**：`npm run pack:win`，在「无敌巨兽」或 Windows 上执行，输出 x64 NSIS 安装 EXE。

命令只生成本地测试包，不上传。详细先决条件和输出路径见 [本地运行和打包](tauri-prototype/README.md)。
