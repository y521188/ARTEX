# ARTEX 本地审查 · Windows

解压后双击 `Start Review.cmd`。需要安装带 Tkinter 的 Python 3.10 或更高版本（Windows 官方安装包默认包含 Tkinter）。无需运行 Docker 或登录 ARTEX 网页控制台。

- 直接撰写或打开已有的文本材料。关闭应用时保存草稿，也可随时导出 Markdown。
- 如需摘要，选择「连接模型」，输入自己的 OpenAI API Key，选择模型并保存。密钥用当前 Windows 用户的 DPAPI 加密。每次提交摘要前，应用会确认是否向 OpenAI 发送选中的材料。
- 应用启动时检查本仓库的稳定审查版 Release，也可手动检查。确认安装后，应用校验 GitHub 提供的 SHA-256，更新 `app.py`，重新打开即可。草稿和密钥保存在 `%LOCALAPPDATA%\ARTEX Review`，与安装目录分开。

这是独立的审查记事工具。支持整理已有材料和生成待复核摘要，没有 ARTEX 网页控制台集成、本机 Agent 委派或 ChatGPT 账号登录。
