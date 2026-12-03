# pets

#### 介绍
{**以下是 Gitee 平台说明，您可以替换此简介**
Gitee 是 OSCHINA 推出的基于 Git 的代码托管平台（同时支持 SVN）。专为开发者提供稳定、高效、安全的云端软件开发协作平台
无论是个人、团队、或是企业，都能够用 Gitee 实现代码托管、项目管理、协作开发。企业项目请看 [https://gitee.com/enterprises](https://gitee.com/enterprises)}

#### 软件架构
软件架构说明


#### 安装教程

1.  xxxx
2.  xxxx
3.  xxxx

#### 使用说明

1.  xxxx
2.  xxxx
3.  xxxx

#### 参与贡献

1.  Fork 本仓库
2.  新建 Feat_xxx 分支
3.  提交代码
4.  新建 Pull Request


#### 特技

1.  使用 Readme\_XXX.md 来支持不同的语言，例如 Readme\_en.md, Readme\_zh.md
2.  Gitee 官方博客 [blog.gitee.com](https://blog.gitee.com)
3.  你可以 [https://gitee.com/explore](https://gitee.com/explore) 这个地址来了解 Gitee 上的优秀开源项目
4.  [GVP](https://gitee.com/gvp) 全称是 Gitee 最有价值开源项目，是综合评定出的优秀开源项目
5.  Gitee 官方提供的使用手册 [https://gitee.com/help](https://gitee.com/help)
6.  Gitee 封面人物是一档用来展示 Gitee 会员风采的栏目 [https://gitee.com/gitee-stars/](https://gitee.com/gitee-stars/)

### 本地开发联调

1. 启动本地后端，并给本地测试账号开通「桌宠」（desktop-pets）权限。
2. 把项目根目录的 `.env.example` 复制为 `.env`，设置 `PETS_API_ORIGIN=http://127.0.0.1:8998`。如后端端口不同，只改端口，地址末尾不加 `/api`。
3. 退出旧的桌宠开发实例，再从本目录执行 `npm start`，使用本地测试账号登录。

登录、聊天和提醒同步都会走该地址。同一台机器可用 HTTP 回环地址，跨机器请使用可信的 HTTPS 后端。开发后端的会话和桌宠数据与线上隔离；打包后的应用忽略 `.env` 和此环境变量，仍走正式服务。开发模式不检查安装包更新。本地 HTTP 头像沿用首字头像占位，不放宽正式客户端的图片安全策略。

### 桌宠账号、素材与更新

- 从后台生成的限时首装链接下载并安装。安装器不读取设备密钥；首次从桌宠托盘或聊天入口登录具备桌宠产品权限的账号。
- 角色由服务端返回稳定角色 ID。默认小眼镜沿用原素材；其他角色可在 assets/roles/<roleId>/ 添加经过校验的 pet.json 和 WebP 图集，无需在业务代码中硬编码用户；婧婧即为此格式。必须有待机和左右移动，缺少其他动作时回到本角色待机。请确保动作名、行、列、时长与素材一致。
- 本地基础提醒无须联网。登录后按账号分开缓存同步的提醒规则；账号切换销毁旧聊天窗并取消旧会话请求。
- 当前实现 Windows x64 私有半自动更新。仅在用户确认「下载更新」后下载，校验大小与 SHA-512，保留系统来源标记后打开安装包所在文件夹；不自动运行安装包。
- 旧版迁移请提前备好新版首装链接，人工覆盖后登录。新版本不再使用旧设备密钥；macOS 更新适配待服务端启用对应发布渠道后再联调。
