# Pets Tauri 小包试验

这是实验工作区，原正式版和后端不动。实验版登录不共用旧凭据。不再读取或导入旧版客户端本机数据，当前版本设置照常保存。具体已测与缺口见 [验收清单](feature-parity.md)。

## 本地运行和打包

以下命令在仓库根目录 `pets-tauri-prototype` 执行，不用进入本子目录：

```sh
npm ci            # 首次配置、依赖有变更时
npm start         # 重新准备界面并启动开发版
npm run check     # 只检查编译，不打开桌宠
```

需要 Node 22 与 Rust stable。「无敌巨兽」会自动使用工作区已有的 Rust 工具链及离线镜像缓存，不用再手动 export，也不需要另一个 Electron 仓库的 `build`。其他电脑使用系统 Rust；Mac 准备命令行开发工具，Windows 准备 MSVC C++ 工具及 WebView2。见 [Tauri 前置条件](https://v2.tauri.app/start/prerequisites/)。

| 执行平台 | 命令 | 产物 |
| --- | --- | --- |
| macOS | `npm run pack:mac` | `tauri-prototype/target/<Mac 目标>/release/bundle/dmg/`，Apple 芯片目标为 `aarch64-apple-darwin` |
| Windows，或已配交叉工具的无敌巨兽 | `npm run pack:win` | `tauri-prototype/target/x86_64-pc-windows-{msvc,gnu}/release/bundle/nsis/`（Windows 用 msvc，Mac 用 gnu） |

命令只生成本地测试包，不自动上传、安装或发版。「无敌巨兽」检测到项目内已安装的工具时，可以直接生成 Windows x64 安装 EXE，不需要连接 Windows 实机。仅打印将执行的命令可加 `-- --plan`，例如 `npm run pack:mac -- --plan`。两份均为实验版，不能替代正式包或双端验收；是否签名或公证由对应构建环境决定。

配置 `PETS_TAURI_API_ORIGIN=http://127.0.0.1:端口` 可运行隔离联调，只连接本机测试服务、不使用生产凭据；打包脚本拒绝在这个变量存在时构建测试包。默认登录凭据独立于正式版。

## 验收

- 同系统、相同显示缩放，和当前 Electron 对比阿强的站姿、尺寸、透明边缘与动作。试验构建直接复制 `ui/pet.html`、CSS、动画代码和阿强原始图集，仅插入桥接脚本；主窗口为 136 × 216 CSS px。
- 在实验版托盘和角色右键验证显示/隐藏、动作、透明置顶、拖拽、点击穿透及恢复、退出。试验托盘与正式版独立。
- macOS / Windows 的打字活动默认关闭；以 `PETS_TAURI_EXPERIMENT_TOOLS=1` 启动时，在托盘「实验工具」中启用。两端只统计按下次数，不读取键码或内容；切到其他应用连续打字、停下、关闭检测各自做原生验收。
- 纯前端回归可用已有 Electron 运行时执行 `renderer-smoke.electron.cjs`。原生桥在这个测试中被替代；不能据此认定 Tauri 原生窗口或原生托盘已验收。
- 打包获准后分别记录 Windows x64 EXE 和 macOS arm64 DMG 的实际字节数，以及 Windows 新装时缺 WebView2 的额外下载量。原型素材目录大小不是安装包体积；20 MB 是各端验收目标，不是当前结果。
