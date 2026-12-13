# 协作约定

- 如果安全限制会影响用户要求的步骤或验收结果，在动手前直接说明具体限制及其影响。执行中才发现限制时立即说明。需要改变交付范围或提供替代方案时，先把差别说清楚，并让用户决定是否继续。

## AI 接手 / 推送 / 覆盖桌面

每个 AI 接手后都按这个顺序走；不要跳过验收，也不要把无关改动一起提交。

1. **接手先看现场**
   - `git status --short`：有别人尚未提交的改动时，不要 `checkout` / `reset` / 覆盖，先问清楚。
   - 工作区干净时再 `git pull --rebase`；有冲突先解决。
2. **改完先自检**
   - 前端：`cd web && npx tsc --noEmit`；需要时 `NEXT_EXPORT=1 npm run build`。
   - 后端：`go test` 覆盖受影响包，至少 `go build ./cmd/artex`。
   - Go 构建缓存放在仓库内：`GOCACHE=.gocache`、`GOTMPDIR=.gotmp`（受限终端写系统临时目录可能失败）。
3. **只提交本次改动并推送**
   - 先 `git diff` 复核，`git add <本次文件>`；不要无脑 `git add -A`。
   - 提交信息用 `<area>: <what>`，例如 `web(chat): open workspace folder`。
   - `git push` 后再部署；桌面上运行的代码要对应刚推送的提交，不能是未提交的工作区。
4. **覆盖桌面版（本机）**
   - 有 `scripts/deploy-desktop.ps1` 时优先用：
     `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-desktop.ps1`
     - 只改后端：加 `-SkipFrontend`
     - 只替换不启动：加 `-NoRestart`
   - 没有脚本时手动：`NEXT_EXPORT=1 npm run build` → `robocopy web\out server\webui\dist /MIR` → `go build -tags embedui -o .gotmp\artex-release.exe ./cmd/artex` → 停桌面进程 → 备份 `artex.exe` → 覆盖 → 启动。
   - `scripts/deploy-desktop.ps1` 和 `docs/desktop-release.md` 是本机文件（已在 `.git/info/exclude`），不要提交；换机器时按“没有脚本”的手动步骤走。
   - 替换 exe **不会**更新 `resources\app`。改了 `desktop-shell/main.js` / `preload.js` 要单独同步到桌面，并保留安装版的 `-embedded-pg-dir D:\ARTEX-PG`。
   - 不要提交 `web/out`、`server/webui/dist`、`.gotmp`、根目录 `artex.exe`。
5. **验收**
   - `http://127.0.0.1:8790/api/ready` 返回 200。
   - 桌面窗口能打开；聊天页「打开文件夹」、对话列表、侧边栏高亮正常。
   - 失败时停应用，用桌面目录的 `artex.exe.bak-*` 回滚。
6. **汇报**
   - 回复里写清：commit hash、部署 exe 的 SHA256、验收结果；若没做桌面覆盖，说明原因。
