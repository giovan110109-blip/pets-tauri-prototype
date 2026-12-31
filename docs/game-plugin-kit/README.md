# 醒酒器 · 聊天小游戏开发套件 v1

两位好友从聊天中进入同一房间。这个套件附两个独立的可打包示例：四连棋（轮流落子）和一起种树（不分回合），包含可运行界面、双座位预览、消息 SDK、类型、清单和离线打包工具。不是安装器，也不是线上服务。

## 五分钟跑出第一局

1. 解开「开发模板」ZIP。保持 `examples/four-in-a-row/` 下目录结构。样例中的两种棋子除颜色外还用圈/方区分。
2. 在解压后的根目录执行 `python3 -m http.server 8042 --bind 127.0.0.1`，浏览器打开 `http://127.0.0.1:8042/simulator/`。不要直接用 file:// 打开，也不要用局域网地址。此预览不使用账号、后端或真实好友，关闭终端即停止。
3. 两个格子分别代表两个好友，各执一方。按次序点击列号 2、3、2、3、2、3、2；双方应分别显示「你赢了／对手获胜」。退出再进不会替你认输。「重新开始预览」会重置预览。
也可以点「一起种树」：两人分别浇一次水，进度都显示 2/20；自己的冷却不会阻止好友操作。退出再进保留这局预览，关闭预览器才清空本地示例。真实后端持久化另行验证。
4. 复制示例到自己的目录，如 `my-game`，改清单、封面及布局。要预览自己的资源，可用副本套件中的 `examples/four-in-a-row/` 或 `examples/grow-together/` 放置相应玩法的待测内容（保持入口 index.html），不要修改已发布版本的文件。
5. 在套件根目录运行：

```sh
python3 tools/package.py check examples/four-in-a-row
python3 tools/package.py pack examples/four-in-a-row four-in-a-row-1.0.0.zip
python3 tools/package.py pack examples/grow-together grow-together-1.0.0.zip
node --test tests/*.test.cjs
```

最后的 ZIP 才是游戏上传包，根目录直接是 manifest.json 和 index.html。上传后台后「校验 → 双人预览 → 发布」。首次开通需要已支持插件 v1 的客户端、后端与隔离资源服务；不能把开发机预览当作上线验收。

## 协议不限定棋盘

插件收到的 `RoomView.gameState` 是后端按当前座位投影的 JSON 对象，不能把对手的暗牌或答案一并发出。SDK 不认识落子，也不决定轮次。非棋盘例：双人同时选词时 `turnSeat: null`，某一座位可能看到 `gameState = { prompt: "周末去哪", options: ["野餐","看展"], myChoice: null, peerReady: false }`；发送的是 `{ type: "choose", payload: { option: 1 } }`，不是模拟棋盘坐标。猜词的题干、抢答的计时、比分都由各自模板定义。该选词流是协议测试示例，不是已上架游戏。

本地四连棋示例展示 `connect-n@1`。其 `gameState.board`、`drop` 动作仅属于这个模板。SDK 只传递 JSON，插件不能上报胜者；动作范围、数据可见性、超时和胜负由服务端注册模板校验。

## 能改什么

- `manifest.schema.json`：静态校验结构；打包工具还验证文件存在、相对路径、文件类型、尺寸和棋盘交叉约束。
- `examples/four-in-a-row/assets/sdk.js`：随游戏打包的真实 SDK；`sdk.d.ts` 描述返回和动作类型，无需安装 npm 依赖。
- `rules.template` 为 `connect-n@1`：棋盘各边 4–12，连续棋子数量 3 至较短边，回合 15–300 秒。列从 0 起、行从上向下；空格 null，圈 0，方 1。更改现有游戏版本必须提高 x.y.z，现存房间不会被新版换肤。
- 建议只使用英数、连字符、下划线的相对文件名。无服务器代码、外部资源或依赖目录。示例打包器采用保守白名单，ZIP 上限 20 MiB、解包上限 60 MiB、最多 500 文件；具体上架以后台校验报告为准。

## 长期玩法：一起照顾一棵树、一盆花或一只宠物

`grow-together` 声明 `mode: "shared-care"`、`rules.template: "shared-care@1"`。自己的快照带 `gameState.species/growth/growthTarget/stage/membersCareCounts/nextCareAt`；此玩法不需要棋盘、轮到谁、截止时间或赢家，`turnSeat/deadlineAt/result` 都可以为 null。一方离开聊天室对局仍可保留，回访以服务端快照为准；不会自动催好友。

树和花可发 `water`，宠物可发 `care`，payload 都是空对象。每人独立冷却，以服务端时间为准；快速双击不得重复加成长。共养对象只对两名成员开放。示例 5 秒是为了容易演示，实际活动可把 cooldownSeconds 调大（5–86400 秒），growthTarget 为 2–200。后台必须已注册对应模板并开启插件才可上架；本地预览不是已上线证明。

## 写一手棋

```js
const sdk = window.GiovanGame
const room = await sdk.ready()
const off = sdk.onState(render) // 相同或较旧同步不应重复播胜负动画
await sdk.submitAction({
  actionId: crypto.randomUUID(), expectedRevision: room.revision,
  type: 'drop', payload: {column: 3}
})
// 离开时 off()；退出窗口用 sdk.exit()，不要替玩家认输。
```

只有隔离 iframe 的父宿主派送一次 `giovan.game.v1` 通道；之后状态和动作通过专用 MessagePort。不要自己登录、发送聊天、访问好友列表、文件或 Tauri。服务端按版本、玩家和轮次确认动作并判胜。不要把 turnSeat 为空统一解释为结束；同步决策时两边都可能可以操作。网络结果不明先恢复局面，不盲发新编号。平局与取消不是同一结果。大厅可导入其他复用同一模板的包；不同胜负规则先扩展后端，不能上传服务端脚本。

## 交付检查

在模拟器验双向回合、非法一步、重复请求、断线重新进入、平局、超时；在线验收还需两名授权测试账号分别在 Mac 和 Windows 从聊天发邀请、应邀、完成和复盘。旧客户端与内置游戏不得依赖插件目录。下载的开发 Skill 和模板不是正式游戏 ZIP，不要混传。

## 双人经营与制作

将 `profiles/farm-example.json` 的 `mode` 和 `rules` 放入自己的完整清单，使用新游戏 ID。此配置片段需配合自己编写的游戏界面。两人共用一个长期存档，旧世界继续使用原版。无需回合或胜负，双方都可以操作。

- `mode` 为 `cooperative`，模板为 `resources@1`。清单最多 16 KiB。资源和动作各 1–32 项，名称以小写英文字母开头，仅含英文字母、数字、下划线，最长 32 位，禁用 constructor、prototype。
- 每项资源声明 scope（shared 或 personal）、整数 max（1–1000000）和 initial（0 至 max）。动作声明个人独立冷却 cooldownSeconds（整数 0–86400）和非空 changes。每个变化是已声明资源的非零整数增量，绝对值不超过该资源上限。任意一项不足或超限，整步取消。
- 通过 SDK 提交动作名和空 payload，例如 `{actionId: crypto.randomUUID(), expectedRevision: room.revision, type: 'bake', payload: {}}`。读取 gameState.shared、gameState.personal 和 gameState.readyAt（本人的各动作下次可用时间，Unix 毫秒，未使用时无对应键）。以服务器快照为准。版本冲突时刷新后由玩家重新确认。
- 本地工具可校验清单，随附双窗模拟器只演示原有两个游戏。使用已更新的后台预览，座位 0 收获 harvest 后共享粮食从 1 变 3，座位 1 烘焙 bake 后剩 1，只有座位 1 的面包变成 1。预览可选，发布不要求完成上述操作。
