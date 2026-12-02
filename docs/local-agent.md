# 本地 Agent 模式

`-local` 启动一个单用户本地 agent：不需要 PostgreSQL、不需要 Docker、没有登录页。
状态存在本机 SQLite，报告与证据存在工作区目录；首次使用只需在网页里填一个模型 API Key。

本地页面支持设置模型和流式对话。任务、发现摘要和 Markdown 报告可通过本地 HTTP API 录入和读取。
SQLite 也包含工具调用与审批的记录表。

## 启动

```powershell
Push-Location web
npm ci
$env:NEXT_EXPORT = "1"
npx next build
Pop-Location

New-Item -ItemType Directory -Force server/webui/dist, dist | Out-Null
Copy-Item -Recurse -Force web/out/* server/webui/dist
$env:CGO_ENABLED = "0"
go build -tags embedui -ldflags "-X main.defaultMode=local" -o dist/artex-local.exe ./cmd/artex
.\dist\artex-local.exe
```

- 双击 `dist/artex-local.exe` 即可启动本地模式。默认监听 `127.0.0.1:8790`，并自动打开浏览器。
- 默认数据目录：Windows `%LOCALAPPDATA%\ARTEX`，macOS `~/Library/Application Support/ARTEX`，Linux `~/.config/ARTEX`。
- Windows 上，如果新目录还没有数据库，启动时会优先复用已有的 `%APPDATA%\ARTEX\artex.db`。数据库、密钥和工作区会继续从原目录读取。显式传入 `-data` 时直接使用指定目录。
- `-data <dir>` 指定数据目录；`-local-addr 127.0.0.1:8791` 改端口。
- `ARTEX_NO_BROWSER=1` 不自动开浏览器（脚本/测试用）。

Docker 里的旧控制台（8787）不受影响：不带 `-local` 时仍走原来的 PostgreSQL/密码流程。

## 目录结构

```
<data>/
  artex.db                 SQLite（WAL）
  secret.key               AES-256 密钥（0600），加密 API Key
  workspace/tasks/<id>/    每个任务的工作区（首次保存报告时创建）
    report.md
    evidence/              截图、证明文件
    http/                  抓包
    screenshots/
  artifacts/               导出物
  logs/                    本地日志
```

## 数据库表

| 表 | 用途 |
|---|---|
| `settings` | 非敏感配置：`llm.provider` / `llm.model` / `llm.base_url` |
| `secrets` | AES-256-GCM 密文：目前是 `llm.api_key` |
| `conversations` | 会话 |
| `messages` | 会话消息（user/assistant/tool） |
| `tool_calls` | 工具调用：pending → done / error / denied |
| `approvals` | 待审批 / 已批准 / 已拒绝 |
| `tasks` | 本地任务 |
| `findings` | 任务下的发现 |

启动时自动初始化 SQLite。建表和 `PRAGMA user_version` 在同一个事务内提交。WAL 开启时，SQLite 可能在运行期间创建 `artex.db-wal` 和 `artex.db-shm`。
手动迁移 Windows 旧目录时，先退出本地进程，再一起复制数据库、同目录下仍存在的 WAL 文件、`secret.key` 和工作区。

## 本地 HTTP API

只监听回环地址；所有请求的 `Host` 必须是 `localhost` 或回环 IP（防 DNS rebinding）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/local/status` | 用户、数据目录、计数、模型是否已配置 |
| GET | `/api/local/settings` | provider / model / base_url（**不返回 key**） |
| PUT | `/api/local/settings` | 保存 provider、model、base_url、api_key |
| GET | `/api/local/health` | 健康检查 |
| POST | `/api/local/chat` | 流式回复并保存消息 |
| GET | `/api/local/conversations` | 会话列表 |
| GET | `/api/local/conversations/{id}/messages` | 会话消息 |
| GET | `/api/local/tasks` | 最近 100 条任务 |
| POST | `/api/local/tasks` | 创建任务，提交 `title` 和可选的 `target` |
| GET | `/api/local/tasks/{id}` | 任务详情 |
| PATCH | `/api/local/tasks/{id}` | 更新 `status` |
| GET | `/api/local/tasks/{id}/findings` | 任务的发现摘要 |
| POST | `/api/local/tasks/{id}/findings` | 记一条摘要，提交 `title` 和可选的 `severity`、`summary` |
| GET | `/api/local/tasks/{id}/report` | 以纯文本读取 `report.md` |
| PUT | `/api/local/tasks/{id}/report` | 提交 `{"markdown":"…"}` 并替换报告 |

任务、发现摘要和报告的写入请求使用 `Content-Type: application/json`。

## 安全边界

- 不做登录：能在这台机器上以当前用户身份运行程序的人，本来就能读这个数据库和 `secret.key`。
  这是单机工具的信任模型；不要把数据目录放到共享盘或公开目录。
- `secret.key` 丢失后，已保存的 API Key 无法恢复，需要在页面上重新填写（数据库本身不加密）。
- 任务工作区里的报告、截图、抓包默认是明文；不要把密码/token 写进报告。
