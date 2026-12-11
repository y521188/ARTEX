# 对话优先控制台改造方案（Agent-first Console）

> 状态：草案 v1  
> 目标：把 ARTEX 从"先学界面、再干活"改成"对 agent 说目标、它自己操作平台"；控制台保留为证据复核面板。  
> 范围：不改引擎、不改存储模型；只补"管理工具层 + 权限确认 + 入口顺序"。

---

## 1. 背景

当前形态已经接近 agent-first：

- 引擎侧：`auto` 编排 agent 已有跨任务工具（`server/orchestration.go:68` 的 `orchestrationTools()`）：
  `spawn_task`、`list_tasks`、`pause_task`、`get_task_graph`、`list_task_findings`、
  `add_task_hint`、`list_llm_profiles`、`update_finding_report`、worker trace 系列等。
- 执行侧：`planner` / `worker` / `mainagent` 各有完整工具集（`agent/toolcatalog.go:48`）。
- 对话侧：会话绑定 `agent_key`，`auto` 会话可以一句话开任务并盯进度（`server/conversations.go:120`）。

真正的问题不在架构，而在**入口与操作面**：

1. 用户默认落在控制台，要先用懂 5 个页面（任务/资产/发现/工具/模型）才能开始；
2. 控制台的很多操作 **agent 没有对应工具**（只能看，不能建/改/测），例如 LLM profile 只能 `list`，用户还得回 UI 手填 key；
3. 写操作没有"确认档位"，给 agent 管理权限等于把操作员权限交给模型。

本方案补的就是这三块。

---

## 2. 目标形态

```
用户：一句话（"审 X，用 DeepSeek，出中文报告"）
        │
        ▼
  auto 编排 agent（对话页，默认入口）
        │  spawn_task / 管理工具 / 报告
        ▼
  引擎（planner + worker）——不变
        │
        ▼
  控制台：只做"证据复核"（图、traffic、findings、日志）
```

原则：

- **对话是入口，控制台是审计面**，两者共用同一套 API，不出现"只在 UI 里有"的能力。
- **工具是能力边界**：UI 能做的，agent 最终也应能做；但写操作必须经过权限决策。
- **不重复实现**：工具 handler 直接复用 HTTP handler 的底层函数，避免逻辑分叉。

---

## 3. 能力缺口清单

| 控制台能力 | 现有 HTTP 接口 | agent 现状 | 需要补 |
|---|---|---|---|
| 新建/修改 LLM profile | `POST /api/llm/profiles`（`server/server_mgmt.go:2141 pgSaveProfile`） | 只有 `list_llm_profiles` | `create_llm_profile` / `update_llm_profile` |
| 测试模型连通 | `POST /api/llm/test`（`server/server.go:917`） | 无 | `test_llm_profile` |
| 激活 profile | `POST /api/llm/profiles/active`（`server/server.go:1098`） | 无 | `activate_llm_profile` |
| 工具绑定到 agent | `PUT /api/tools/{key}` + 绑定表 | 无 | `set_agent_tool_binding` |
| 恢复/删除任务 | 无 DELETE/resume 之外的公开路由（`POST /api/tasks/{id}/control` 只有 pause/resume） | 只有 `pause_task` | `resume_task` / `delete_task` |
| 导出审查报告 | 无（findings 分散） | 无 | `export_task_report` |
| 新建 agent / 改 prompt | `/api/agents/*`（`server/server.go:1034-1052`） | 无 | P2，暂不做 |

---

## 4. 方案

### 4.1 工具层：在 `orchestrationTools()` 增加 `console_*` 工具

注册位置：`server/orchestration.go:68`

```go
func (s *Server) orchestrationTools() []actool.CoreTool {
	return []actool.CoreTool{
		// ... 现有 ...
		s.toolCreateLLMProfile(),
		s.toolUpdateLLMProfile(),
		s.toolTestLLMProfile(),
		s.toolActivateLLMProfile(),
		s.toolSetAgentToolBinding(),
		s.toolResumeTask(),
		s.toolDeleteTask(),
		s.toolExportTaskReport(),
	}
}
```

工具签名（全部走 `roTool` / `wrTool`，后者带 `permission.AskUser`）：

#### `create_llm_profile`（写，确认）

```json
{
  "name": "DeepSeek 主号",
  "format": "openai",             // openai | anthropic | bedrock-gateway
  "base_url": "https://api.deepseek.com",
  "model": "deepseek-chat",
  "api_key": "sk-...",             // 必填；返回里永不回显
  "streaming": true,
  "proxy": "",
  "price_input_per_m": 0.28,
  "price_output_per_m": 0.42
}
```
返回：`{"id": 8, "name": "...", "model": "...", "key_hint": "…ab12"}`

实现：抽一个 `(s *Server) saveLLMProfile(ctx, req saveProfileReq) (*db.LLMProfile, error)`，把
`pgSaveProfile`（`server_mgmt.go:2141`）里"掩码代理解析 / 路由变更强制重填 key / bedrock header 校验"
（`server_mgmt.go:2175-2210`）搬进去，HTTP handler 与工具共用。**不允许复制第二份校验逻辑**。

#### `update_llm_profile`（写，确认）

入参：`id` + 可选字段（name/base_url/model/api_key/proxy/...）。
语义与 `pgSaveProfile` 的 update 分支一致：空 `api_key` = 保留原 key；
改了 `format/base_url/proxy` 而没给新 key → 返回错误 `enter the API key when changing the provider, base URL or proxy`（原样复用）。

#### `test_llm_profile`（读）

入参：`profile_id`。复用 `POST /api/llm/test` 的实现，返回：
```json
{"ok": true, "latency_ms": 414, "model": "deepseek-chat", "reply": "OK"}
```
失败时 `ok=false` + `error`（如 `status 401 ... api key: ****e236 is invalid`），**不回显完整 key**。

#### `activate_llm_profile`（写，确认）

入参：`profile_id`。复用 `pgActivateProfile`。

#### `set_agent_tool_binding`（写，确认）

入参：`agent_key`、`add: [tool...]`、`remove: [tool...]`。
复用 `AddAgentToToolBinding` / `RemoveAgentFromToolBinding`。
用途：用户说"给 worker 加某个自定义工具"时不用点界面。

#### `resume_task` / `delete_task`（写，确认）

入参：`task_id`。`resume` 走现有 `POST /api/tasks/{id}/control` 的 resume 分支；
`delete` 直接调 `DELETE /api/tasks/{id}` 的底层函数（注意它同时删 findings/traffic，**必须二次确认**）。

#### `export_task_report`（读，写文件）

入参：`task_id`、`format`（`markdown` | `json`）、`out_path`（可选，默认任务工作区 `report.md`）。
组装：任务元信息 + goals/constraints + findings（含 severity/vulnclass/PoC）+ 关键 facts + 意图时间线，
输出 Markdown。数据全部来自现有 store 查询（`listTaskFindings`、`getTaskGraph` 已可复用）。
P2 再考虑"让 reporter agent 润色"，P0 只做确定性拼装。

### 4.2 绑定与种子

- `agent/toolcatalog.go` 的 `builtinToolsByAgent()` 目前 `"auto"` 只绑了 7 个域工具；
  这些新工具属于 `orchestrationTools()`，走 `seedAutoDefaultBindings()`（`server/orchestration.go:1157`）自动绑定：
  只需把种子 flag 升版为 `auto_default_bindings_v4`，旧库会补绑，新库天然绑定。
- 同时**不要**把 `console_*` 绑给 `worker`/`planner`：执行 agent 不应有管理权限
  （`agent/orchestrator_tools_test.go:77 TestOrchestratorAgentsExcludeExecutionTools` 需要扩展断言）。

### 4.3 权限与审计

三档：

| 档 | 实现 | 工具 |
|---|---|---|
| 只读 | `permission.Allowed()` | `list_*`、`test_llm_profile`、`export_task_report` |
| 确认 | `permission.AskUser("创建 LLM profile「X」并写入密钥？")` | `create/update/activate_llm_profile`、`set_agent_tool_binding`、`resume_task`、`delete_task` |
| 禁止 | `permission.Denied(...)` | 暂不开放（删除 task 之外的高危操作） |

`AskUser` 已在 `mcphttp/client.go:428` 有用法先例；桌面端窗口需要能渲染该确认（若当前 UI 未接，
P0 可先用 `wrTool` 默认行为 + 对话里让模型先复述参数，P1 再接 UI 审批）。

审计：`agent/tool_usage.go` 的 `meteredTool` 已记录 `tool_key/agent_key/task_id`，
新工具走同一注册路径即可被计量；另外在工具内 `log.Printf("[console] ...")` 记录关键动作。

**密钥安全**：

- `db.LLMProfile.APIKey` 是 `json:"-"`，列表永不回显；
- 工具返回只给 `key_hint`（末 4 位）；
- 风险：用户在对话里粘贴 key 会落进会话记录。缓解：
  1. 工具文档明确"优先在 UI 填 key"；
  2. P1 加 `request_llm_key` 工具：不接收 key，而是返回一个"去 UI 填写"的深链；
  3. 会话表已有加密能力（`db/secrets.go` AES-256-GCM），如需可在 P2 对用户消息里的 `sk-` 模式做脱敏。

### 4.4 入口与 UI

| 改动 | 位置 | 说明 |
|---|---|---|
| 新对话默认 `auto` | `web/src/app/(main)/chat/page.tsx` 新建会话逻辑 | 目前按 agent 列表选择；默认选中 auto，其他 agent 折叠进"高级" |
| Dashboard 顶部输入框 | `web/src/app/(main)/dashboard/page.tsx` | "对 agent 说目标 →" 回车即开 auto 会话 |
| 控制台保留 | 不动 | 任务详情/发现/traffic/日志作为复核面板 |
| 任务详情侧栏 | 任务页 | 加"就这个任务问 agent"按钮，带入 task 上下文 |

不做的事：不把控制台藏起来、不删任何页面、不改引擎流程。

### 4.5 成本控制

- 工具返回**摘要化**：`list_tasks` 默认 20 条、`get_task_graph` 只回统计 + 前 N 节点；
- `export_task_report` 只写文件并回路径，不把全文塞回上下文；
- 大字段（worker trace）保持现有分页/搜索工具，不新增"全量读"。

---

## 5. 实施阶段

### P0（2–3 天）——最小闭环

1. 抽 `saveLLMProfile` 共用函数，HTTP handler 改调它（行为不变，现有测试 `server/mgmt_test.go`、`server/secrets_api_test.go` 必须全绿）。
2. 实现 `create_llm_profile` / `test_llm_profile` / `activate_llm_profile`，绑到 auto。
3. 对话页默认 agent = `auto`。
4. 测试：`go test ./server/...`、`go test ./agent/...`。

验收：在对话里说"帮我配一个 DeepSeek 的模型并测试"，agent 完成创建 + 测试，全程不打开设置页。

### P1（3–4 天）——权限与闭环

1. `update_llm_profile`、`set_agent_tool_binding`、`resume_task`、`delete_task`（AskUser 确认）。
2. 桌面端/网页端渲染 AskUser 确认交互。
3. `export_task_report`（Markdown 拼装）。
4. 扩展 `orchestrator_tools_test.go`：新工具只属于 auto。

验收：对话里"删掉任务 3 并导出报告"→ 出现确认 → 确认后完成；worker/planner 工具集不出现 `console_*`。

### P2（1 周）——体验收敛

1. 把常用流程做成 skill/preset（"完整审查"、"复核发现"、"出报告"），用户只说目标。
2. 任务页"问 agent"入口。
3. 可选：会话消息 `sk-` 脱敏。

---

## 6. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| 误删任务/findings | 证据丢失 | `delete_task` 必须 AskUser；P0 不开放 |
| key 落进会话记录 | 泄露 | 返回掩码；建议 UI 填 key；P2 脱敏 |
| 工具逻辑与 HTTP 分叉 | 两套校验不一致 | 强制共用 `saveLLMProfile`，测试覆盖两条路径 |
| 权限确认打断流程 | 体验差 | 只读默认放行；确认只覆盖写操作 |
| token 成本上升 | 贵 | 工具返回摘要化；大对象走文件 |

回滚：`console_*` 工具通过 tools 表绑定，解绑即消失（`set_agent_tool_binding` 或 UI）；
代码侧保留 `ARTEX_CONSOLE_TOOLS=off` 环境开关，关闭后 `orchestrationTools()` 不返回这批工具。

---

## 7. 测试清单

- `server/orchestrator_tools_test.go`：auto 含 `console_*`；worker/planner 不含。
- `server/mgmt_test.go`：HTTP 与工具两条路径创建 profile 结果一致；路由变更不重填 key 报同样的错。
- `server/secrets_api_test.go`：`list_llm_profiles` 与工具返回均不含明文 key。
- 新增 `server/console_tools_test.go`：`export_task_report` 对空任务/有 finding 任务各一例；`delete_task` 在未确认时不执行。
- 手工验收：桌面版一句话跑完"建 profile → 测试 → 开任务 → 出报告"。

---

## 8. 开放问题

1. `AskUser` 在桌面 Electron 窗口里目前是否有渲染路径？需要确认 `mcphttp` 之外的确认 UI。
2. `delete_task` 与 task archive 的关系：是否需要软删除（`task_archive`）优先？
3. LLM profile 的 `format=bedrock-gateway` 需要自定义 header，工具 schema 是否暴露 `custom_headers`（有泄密风险，倾向 P2）。
4. 报告模板是否需要用户可编辑（放 `skills/` 还是内置 Go 模板）。
