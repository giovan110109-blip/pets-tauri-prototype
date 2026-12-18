不需要你启动 我本地有启动
没让你打包 不要主动打包

新增或改版桌宠界面，先读 [桌宠 UI 规范](docs/ui-guidelines.md)。

新增或改版小游戏、游戏通知或结算卡片，先读 [小游戏开发与通知规范](docs/mini-games.md)。

项目规范以以下四份文档为准，按变更涉及范围阅读并同步维护。

- [开发规范](docs/development.md)规定功能边界、入口与验证流程。
- [代码规范](docs/code-style.md)规定 JS、Rust、桥接、持久化和测试写法。
- [样式与交互规范](docs/ui-guidelines.md)管理窗口、控件、主题与反馈。
- [游戏开发规范](docs/mini-games.md)管理对局、结算、通知和联调。

离线回归使用 `npm run test:all`。测试只运行隔离用例，不启动桌宠，不生成安装包。记录未验证的平台和真实账号场景。
