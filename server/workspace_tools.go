package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	actool "github.com/Autumn-27/norma/tool"
)

const workspaceToolReadLimit = 32 << 10 // what the assistant may read in one call

const workspaceGuide = `# 怎么用这个控制台

这就是 ARTEX。你现在看的页面就是它。

1. 输入框最左边是模型。没填密钥时显示「无」。点它，或到「系统 → 大语言模型」里填 API Key 并设为当前，这里就会变成模型名。
2. 旁边的菜单是助手，不是模型。
   - Auto：教你怎么用，也能帮你建任务、改技能和工具。
   - Penetration Testing：自己去做渗透。
   - Report writer：给已经确认的漏洞写报告。
   - Vulnerability Retest：拿已有漏洞的证据再测一遍。
3. 要真正测一个目标：在对话里说清测谁、想达成什么。Auto 会把活派给测试助手，自己不去扫。
4. 材料放在左侧「工作空间」。助手只能读那里的文件，不能改，也不能拿这些文件去攻击目标。
`

// ensureWorkspaceGuide drops a starter tutorial into the workspace once.
// An existing file is left alone so a later edit is not overwritten.
func (s *Server) ensureWorkspaceGuide() {
	if s == nil || s.m == nil || strings.TrimSpace(s.m.dir) == "" {
		return
	}
	dir := filepath.Join(s.m.dir, "guide")
	path := filepath.Join(dir, "使用说明.md")
	if _, err := os.Stat(path); err == nil {
		return
	} else if !errors.Is(err, os.ErrNotExist) {
		return
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	_ = os.WriteFile(path, []byte(workspaceGuide), 0o644)
}

func (s *Server) toolListWorkspace() actool.CoreTool {
	return roTool("list_workspace",
		"List one folder inside the operator's workspace. path is relative to the workspace root; empty path lists the root. Read-only. Use this after the operator opens a folder.",
		objSchema(map[string]any{
			"path": strParam("Workspace-relative folder. Empty means the workspace root."),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			var a struct {
				Path string `json:"path"`
			}
			_ = json.Unmarshal(in, &a)
			entries, rel, err := s.workspaceEntries(a.Path)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			return jsonResult(map[string]any{"path": rel, "entries": entries})
		})
}

func (s *Server) toolReadWorkspaceFile() actool.CoreTool {
	return roTool("read_workspace_file",
		"Read a text file inside the operator's workspace. path is relative to the workspace root. Read-only, and only the first 32 KiB of text is returned.",
		objSchema(map[string]any{
			"path": strParam("Workspace-relative file, for example guide/使用说明.md"),
		}, "path"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			var a struct {
				Path string `json:"path"`
			}
			_ = json.Unmarshal(in, &a)
			body, rel, err := s.workspaceText(a.Path)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			return jsonResult(map[string]any{"path": rel, "content": body})
		})
}

func (s *Server) workspaceEntries(rel string) ([]map[string]any, string, error) {
	cp, ok := s.wsResolveConfined(rel)
	if !ok {
		return nil, "", errors.New("invalid path")
	}
	confined, err := wsConfinedRel(cp)
	if err != nil {
		return nil, "", errors.New("invalid path")
	}
	root, err := os.OpenRoot(cp.realRoot)
	if err != nil {
		return nil, "", err
	}
	defer root.Close()
	fi, err := root.Lstat(confined)
	if err != nil {
		return nil, "", err
	}
	if fi.Mode()&os.ModeSymlink != 0 || !fi.IsDir() {
		return nil, "", errors.New("not a folder")
	}
	if err := verifyRootRealDir(root, confined); err != nil {
		return nil, "", errors.New("invalid path")
	}
	dir, err := root.Open(confined)
	if err != nil {
		return nil, "", err
	}
	defer dir.Close()
	ents, err := dir.ReadDir(-1)
	if err != nil {
		return nil, "", err
	}
	if len(ents) > 200 {
		ents = ents[:200]
	}
	out := make([]map[string]any, 0, len(ents))
	shown := s.wsRel(cp.realPath)
	for _, e := range ents {
		info, err := e.Info()
		if err != nil {
			continue
		}
		out = append(out, map[string]any{
			"name": e.Name(),
			"path": s.wsRel(filepath.Join(cp.realPath, e.Name())),
			"dir":  e.IsDir(),
			"size": info.Size(),
		})
	}
	return out, shown, nil
}

func (s *Server) workspaceText(rel string) (string, string, error) {
	cp, ok := s.wsResolveConfined(rel)
	if !ok {
		return "", "", errors.New("invalid path")
	}
	confined, err := wsConfinedRel(cp)
	if err != nil {
		return "", "", errors.New("invalid path")
	}
	root, err := os.OpenRoot(cp.realRoot)
	if err != nil {
		return "", "", err
	}
	defer root.Close()
	fi, err := root.Lstat(confined)
	if err != nil {
		return "", "", err
	}
	if fi.Mode()&os.ModeSymlink != 0 || fi.IsDir() || !fi.Mode().IsRegular() {
		return "", "", errors.New("not a text file")
	}
	if err := verifyRootRealDir(root, filepath.Dir(confined)); err != nil {
		return "", "", errors.New("invalid path")
	}
	f, err := root.Open(confined)
	if err != nil {
		return "", "", err
	}
	defer f.Close()
	buf := make([]byte, workspaceToolReadLimit+1)
	n, err := io.ReadFull(f, buf)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return "", "", err
	}
	body := buf[:n]
	if !utf8.Valid(body) {
		return "", "", errors.New("not a text file")
	}
	text := string(body)
	if n > workspaceToolReadLimit {
		text = string(body[:workspaceToolReadLimit]) + "\n…(truncated)"
	}
	return text, s.wsRel(cp.realPath), nil
}
