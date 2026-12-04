# 本机桌宠 MCP：Windows / macOS

MCP 提供角色查询、参考图导出、动作校验和本机导入。角色与动作由 Codex 配合图像工具制作，经桌宠确认后保存到本机。MCP 默认关闭，使用本机通信，不需要 API Key。设置按桌宠账号分开；关闭开关、退出登录或退出桌宠后，立即断开服务。

## 正式安装版怎么接入

1. 安装带本功能的 Windows 或 macOS 版本并登录桌宠。在桌宠右键菜单或托盘点 **本机 MCP…**，开启开关。
2. 等状态显示「服务已就绪」，点 **接入 Codex**。桌宠会调用本机 Codex CLI 注册并回读结果，不需要开终端。如果客户端提示找不到 Codex CLI，使用「复制手动接入命令」作为备用：Windows 粘贴到 PowerShell，Mac 粘贴到终端。已有不同的同名配置不会自动覆盖。
3. 在 Codex 里问：「用 giovan-pets 列出我的桌宠，告诉我当前角色和帧尺寸。」「服务已就绪」只表示桌宠已在等连接，成功列出角色才算实际接通。若之后移动了桌宠 App 的位置，用 `codex mcp remove giovan-pets` 移除原来入口，再复制和执行一次新命令。

源码开发版用普通 `npm start` 启动后，也能走同样的界面流程。仅用于临时开发时，还可用 `PETS_ENABLE_MCP=1 npm start`，该环境变量在正式包无效，且不覆盖已手动保存的设置。

## 工作流

- `pets_list_roles`：列出本机安装且可用的角色、单帧尺寸与选中标记。工具不会返回账号信息。
- `pets_get_role_reference`：默认只给规格；带 `exportPng: true` 才打开本机 PNG 保存选择器。没确认就不写入，不会把图片或路径返回给 Codex。使用 Skill 或外部模型时，再由你主动把导出的图交给它。
- `pets_validate_action`：把做好的横向静态 WebP 复制到收件箱（Mac：`/tmp/giovan-pets-mcp-$(id -u)/inbox/`；Windows：用户目录下的 `AppData/Local/GiovanPets-MCP/inbox/`），用英文、数字、短横线或下划线命名，例如 `milk-tea.webp`。请求只传文件名、角色 ID（可省略，默认取当前角色）、帧间隔（可省略，默认 90ms）。校验尺寸、单行、帧数、Alpha、实际解码、空帧及每帧是否有透明背景。格式通过不代表动作和角色画得对。
- `pets_import_role`：将制作好的角色文件夹（内含 `pet.json` 和透明 WebP 图集）放进同一个收件箱，例如 `inbox/cream-cat/`。请求传文件夹名 `cream-cat`。桌宠校验后弹出确认，确认后从「角色选择」启用。角色包可以用桌宠角色制作 Skill 生成。
- `pets_import_action`：将单个透明 WebP 图集放进收件箱，请求传文件名、动作名、目标角色 ID 和帧间隔。角色 ID 和帧间隔可省略，默认使用当前角色和 90ms。确认后在目标角色的「动作库」里预览或试播，动作仅当前账号在本机可用。
- 两种导入都只接受收件箱中的名称，取消后不会保存，确认本机导入不会上传或公开素材。

Windows 0.2.10 不包含本机 MCP 菜单。协议采用 [MCP stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)，桌宠与适配器之间在 Mac 用 Unix Socket，在 Windows 用本机命名管道；两者均无 TCP 监听，退出或注销后不再提供角色数据。
