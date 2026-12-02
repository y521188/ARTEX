# ARTEX 本地 Agent 需求文档

- 版本：v0.1（草案）
- 日期：2026-12-02
- 状态：M1 部分已实现，M2/M3 待做
- 相关代码：`server/auth.go`、`cmd/artex/local.go`、`localstore/`、`web/src/components/first-run-key-dialog.tsx`、`docker-compose.desktop.yml`

## 1. 背景

ARTEX 原本是自托管的 Web 渗透测试平台：Go 后端 + Next.js 控制台 + Postgres，首次访问 `/setup` 设置密码，之后用密码登录。目标是把"本地版"改造成装在自己电脑上的 agent：

- 不需要密码、不需要 `/setup`，直接识别当前 Windows 账号；
- 保留原有的完整控制台（侧边栏、任务、发现、对话等），不另做一套界面；
- 第一次进入时填一次模型 API Key，之后照常使用；
- 最终能打包成单文件 exe，双击即用，不依赖 Docker/Postgres。

## 2. 目标与非目标

### 目标

1. 本机启动后，浏览器直接进入原控制台，无登录页、无首次设密码页。
2. 身份来自操作系统账号（`GGBAO\杨柠滔` 这类），并在界面上显示。
3. 首次进入且尚未配置模型时，弹一次 API Key 输入框；保存后不再弹。
4. 保留原控制台的全部页面与交互，不新增独立前端页面。
5. 数据（会话、任务、发现、密钥）只存在本机。
6. 可打包为 Windows x64 单 exe（M3）。

### 非目标（本阶段）

- 不做多用户、远程访问、团队协作。
- 不重写控制台 UI，不替换原有页面。
- 不承诺 macOS/Linux 安装包（代码可交叉编译，但打包只做 Windows）。
- 不做云端同步。

## 3. 用户与场景

- 单机用户：在自己电脑上双击启动，直接用 Windows 账号进入，填一次 Key 开始对话/跑任务。
- 开发者：从源码 `go build` + `next build` 出可执行文件，数据目录可指定。
- 已有 Docker 用户：继续用 `docker compose` 跑完整栈，本地模式通过环境变量开启。

## 4. 功能需求

### FR-1 本地身份与免密登录（已实现）

- 服务只监听回环地址（`127.0.0.1` / `localhost` / `::1`）时，视为本地模式。
- 本地模式下 `GET /api/auth/status` 返回 `{initialized:true, local:true, user:"<OS 用户名>"}`。
- 新增 `POST /api/auth/local`：仅接受 Host 为回环地址的请求，用 `os/user` 当前账号签发 JWT（`sub`=用户名，`local=true`）。
- 本地模式不生成/不打印 setup token；`POST /api/auth/init` 返回 403；`/setup` 页面不可达。
- 远程/Docker（监听 `:8787` 等非回环地址）保留原密码登录与 setup 流程。
- 验证：宿主二进制与本机 Docker 栈均验证通过。

### FR-2 保留原控制台（已实现）

- 不新增独立页面作为主界面；`/local` 实验页面不作为产品入口。
- 原控制台的布局、路由、侧边栏、任务/发现/对话页保持不变。
- 本地模式只改变"进入方式"和"模型配置入口"，不改变页面结构。

### FR-3 首次进入的 API Key 弹窗（已实现）

- 条件：`local=true` 且 `/api/llm/profiles` 为空。
- 位置：原控制台内的模态框，背景仍是原页面。
- 字段：服务商（DeepSeek/OpenAI/Anthropic/兼容 OpenAI）、模型、API Key；兼容端点额外填 Base URL。
- 保存：调用原 `POST /api/llm/profiles` 创建配置，再 `POST /api/llm/profiles/active` 设为默认。
- 保存成功后关闭，不再弹出；"稍后再说"仅关闭本次，下次进入若仍未配置会再提示。
- 已配置模型后，可在原「系统 → 大语言模型」页修改，行为不变。

### FR-4 对话可用（已实现，待回归）

- 保存的 Key 必须真正用于对话：创建 `mainagent` 会话并发送消息，模型返回 `result`。
- 2026-12-02 实测：DeepSeek `deepseek-chat` 返回 "OK"，usage 11983/1，确认 Key 已接入对话。
- 注意：首次保存时 Base URL 若为空会回落到 OpenAI 地址；已在代码与既有配置中修正为 `https://api.deepseek.com`。

### FR-5 本地数据存储（进行中）

- 结构化数据用 SQLite（`modernc.org/sqlite`，纯 Go、可静态编译），单文件 `artex.db`。
- 大对象（报告、截图、抓包、证据）落 `workspace/<task>/` 普通文件。
- 最小表：settings、secrets、conversations、messages、tool_calls、approvals、tasks、findings。
- 密钥用本机 `secret.key`（AES-256-GCM）加密后入库。
- 目标：控制台不再依赖 Postgres；当前 8787 栈仍用 Postgres，`localstore/` 尚未接入控制台。

### FR-6 单文件 exe（待做）

- `go build -tags embedui` 把 Next.js 静态导出嵌入二进制，双击启动。
- 启动后仅监听 `127.0.0.1`，自动打开浏览器到原控制台。
- 数据目录默认 `%APPDATA%\ARTEX`，可用 `-data` 覆盖。
- 不要求安装 Postgres、Node、Docker。

### FR-7 启动与打包（待做）

- 提供 `Start ARTEX.cmd` / 安装包，首次运行完成建库、建目录、配置模型。
- 退出时正常关闭监听与数据库。

## 5. 非功能需求

- NFR-1 安全：本地模式只在回环监听时启用；`/api/auth/local` 与本地 API 校验 Host 为回环，防 DNS rebinding；API Key 加密存储，不回显明文；远程部署不得静默降级为免密。
- NFR-2 隐私：不向除模型厂商外的第三方发送数据；不上传工作区文件。
- NFR-3 兼容：Windows 10/11 x64；路径含中文/空格可用；无管理员权限可运行。
- NFR-4 性能：冷启动 < 2s；空闲内存 < 200MB；SQLite 单写者 + WAL。
- NFR-5 可维护：复用现有 Go/Next 代码；Postgres 与 SQLite 双后端期间保持接口一致。

## 6. 验收标准

1. 全新机器（无任何配置）启动本地版，打开控制台：无密码页、无 setup 页，直接进入。
2. 左下角显示当前 Windows 账号（如 `GGBAO\杨柠滔`），中文不乱码。
3. 未配置模型时弹出一次 API Key 框；填入有效 Key 后保存，弹窗消失。
4. 在「对话」发一条消息，模型正常回复；`/api/llm/profiles` 有且仅有一个默认配置。
5. 刷新/重启后不再弹 Key 框，仍直接进入。
6. 远程（非回环监听）访问时仍要求密码，`/api/auth/local` 返回 404/403。
7. 单 exe 场景：断网可启动、可看历史；联网后可对话。

## 7. 里程碑

- M1 本地身份 + 首启 Key 弹窗 + 原控制台保留（已完成并验证）。
- M2 控制台接入 SQLite，去掉 Postgres 依赖（进行中）。
- M3 单文件 exe + 启动器 + 数据目录（待做）。
- M4 安装包、自动更新、崩溃恢复（待定）。

## 8. 开放问题

- 单 exe 是否保留完整控制台（任务/发现/资产）还是只保留对话与报告？
- Postgres 数据迁移到 SQLite 的策略：空库重来，还是提供导入工具？
- 模型厂商范围：是否内置 Ollama/兼容端点预设？
- 离线模式：无网络时哪些页面可用？
- 代码签名与 SmartScreen 提示如何处理？

## 9. 变更记录

- 2026-12-02：初稿；记录 M1 实现与首次对话验证结果。
