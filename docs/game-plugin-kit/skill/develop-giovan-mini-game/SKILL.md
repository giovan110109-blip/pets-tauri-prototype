---
name: develop-giovan-mini-game
description: 为醒酒器好友聊天开发可导入的双人回合制小游戏 ZIP、皮肤、离线预览及回归。用于桌宠 Mac/Windows 的插件 API v1，不改内置五子棋或你画我猜。
---

# 开发醒酒器聊天小游戏

从 `assets/developer-kit-v1.zip` 取出模板；它不是上传包。读根目录 README、manifest.schema.json、sdk.d.ts。首次开发从 `examples/four-in-a-row` 复制一个工作目录，不覆盖原模板。仓库中未打包使用本 Skill 时，在本套件根目录查找同名文件。

先确认两位好友如何发起/接招，一步可做什么，如何结算；协议字段 gameState/payload 是游戏自定义 JSON，双人同时决策时 turnSeat 可为空；不要让非棋盘游戏模仿落子。随包示例和离线工具识别 `connect-n@1`（对战）与 `shared-care@1`（长期养树、养花、养宠物；无需胜负、回合或截止时间，双方独立照顾）。双人资源经营可用 `resources@1`，按 README 声明共享和个人库存、动作消耗与冷却，在后台预览验证。需要不同规则、隐藏手牌或同步实时输入时，先提出新增服务端模板方案，不伪造支持或把裁判塞进客户端。保留既有内置流程。

游戏只渲染 SDK 快照。提交操作包含随机 UUID 与该步看到的 revision，同一动作重试不换编号；不将收到消息、进入页面或关窗变成落子、认输或发送邀请。只打包静态相对资源，不带登录、原生桥、外站资源、开发工具或后台脚本。

用 README 的本地预览在两个座位跑完整局，验证越回合、旧版本、重进和胜负；用 `python3 tools/package.py check` 和 `pack` 生成游戏 ZIP。交付准确列明本地、宿主联调、双端真机哪些实际通过。打包游戏不等于发布；未经本次明确要求不上架、不部署。

醒酒器 · www.giovan.cn
