package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strings"
	"sync"

	"github.com/Autumn-27/artex/db"
	"github.com/Autumn-27/norma/permission"
	actool "github.com/Autumn-27/norma/tool"
)

// lazyMCPAccess connects only MCP servers explicitly enabled and assigned to
// this chat agent, and only after the model requests one by name.
type lazyMCPAccess struct {
	mu         sync.Mutex
	pg         *db.DB
	agentID    int64
	allowed    map[int64]string
	loader     func(context.Context, *db.MCPServer) ([]actool.CoreTool, io.Closer, error)
	loaded     map[string][]actool.CoreTool
	toolServer map[string]int64
	closers    []io.Closer
	deferred   map[string]actool.CoreTool
	unlock     *actool.UnlockSet
}

func newLazyMCPAccess(pg *db.DB, agentID int64, candidates []*db.MCPServer, deferredNames []string, deferredTools []actool.CoreTool, unlock *actool.UnlockSet, loader func(context.Context, *db.MCPServer) ([]actool.CoreTool, io.Closer, error)) *lazyMCPAccess {
	a := &lazyMCPAccess{
		pg: pg, agentID: agentID, loader: loader,
		allowed: make(map[int64]string, len(candidates)), loaded: map[string][]actool.CoreTool{}, toolServer: map[string]int64{},
		deferred: make(map[string]actool.CoreTool, len(deferredTools)), unlock: unlock,
	}
	for _, m := range candidates {
		a.allowed[m.ID] = m.Name
	}
	for _, t := range deferredTools {
		a.deferred[t.Name()] = t
	}
	for _, n := range deferredNames {
		if _, ok := a.deferred[n]; !ok {
			a.deferred[n] = nil
		}
	}
	return a
}

func (a *lazyMCPAccess) tools() []actool.CoreTool {
	return []actool.CoreTool{a.loadTool(), a.searchTool(), a.executeTool()}
}

// setDeferredTools replaces the pre-resolution registry with tools that have
// passed ARTEX's final tool-binding and metering resolver.
func (a *lazyMCPAccess) setDeferredTools(tools []actool.CoreTool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	deferred := make(map[string]actool.CoreTool, len(tools))
	for _, t := range tools {
		deferred[t.Name()] = t
	}
	a.deferred = deferred
}

func (a *lazyMCPAccess) loadTool() actool.CoreTool {
	serverNames := make([]string, 0, len(a.allowed))
	for _, name := range a.allowed {
		serverNames = append(serverNames, name)
	}
	sort.Strings(serverNames)
	return actool.Build(actool.Spec{
		Name:        "load_mcp_server",
		Description: "Connect on demand to one of these already enabled and assigned MCP servers: " + strings.Join(serverNames, ", ") + ". Lists its tools and schemas. This does not enable, install, or change permissions.",
		Schema:      map[string]any{"type": "object", "properties": map[string]any{"server": map[string]any{"type": "string", "description": "Exact configured MCP server name"}}, "required": []any{"server"}},
		Permissions: func(context.Context, json.RawMessage, permission.Context) permission.Decision {
			return permission.Allowed()
		},
		Run: func(ctx context.Context, in json.RawMessage, _ *actool.ToolContext) (actool.Result, error) {
			var args struct {
				Server string `json:"server"`
			}
			if err := json.Unmarshal(in, &args); err != nil || strings.TrimSpace(args.Server) == "" {
				return actool.Errorf("server is required"), nil
			}
			tools, err := a.load(ctx, strings.TrimSpace(args.Server))
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			var b strings.Builder
			fmt.Fprintf(&b, "Loaded MCP server %q. Discover tools with SearchExtraTools, then invoke them with ExecuteExtraTool.\n", args.Server)
			for _, t := range tools {
				schema, _ := json.Marshal(t.InputSchema())
				fmt.Fprintf(&b, "\n## %s\n%s\nparams schema: %s\n", t.Name(), t.Description(), schema)
			}
			return actool.Text(b.String()), nil
		},
	})
}

func (a *lazyMCPAccess) load(ctx context.Context, name string) ([]actool.CoreTool, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	var id int64
	for candidateID, candidateName := range a.allowed {
		if candidateName == name {
			id = candidateID
			break
		}
	}
	if id == 0 {
		return nil, fmt.Errorf("MCP server %q is not enabled and assigned to this agent", name)
	}
	// Re-check current enablement and per-agent assignment before starting a
	// local process or making a network connection.
	current, err := a.authorizedServer(id, name)
	if err != nil {
		return nil, err
	}
	if sandboxBlocksStdioMCP(current) {
		return nil, fmt.Errorf("stdio MCP servers are unavailable while ARTEX_SANDBOX=required")
	}
	if tools, ok := a.loaded[name]; ok {
		return tools, nil
	}
	tools, closer, err := a.loader(ctx, current)
	if err != nil {
		return nil, fmt.Errorf("load MCP server %q: %w", name, err)
	}
	if closer != nil {
		a.closers = append(a.closers, closer)
	}
	for _, tool := range tools {
		a.toolServer[tool.Name()] = id
		if a.unlock != nil {
			a.unlock.Add(tool.Name())
		}
	}
	sort.Slice(tools, func(i, j int) bool { return tools[i].Name() < tools[j].Name() })
	a.loaded[name] = tools
	return tools, nil
}

// authorizedServer revalidates both enablement and per-agent assignment. It is
// called on load and again immediately before each MCP tool invocation, so a
// mid-turn revocation takes effect without allowing a stale connected client.
func (a *lazyMCPAccess) authorizedServer(id int64, name string) (*db.MCPServer, error) {
	servers, err := a.pg.ListMCP()
	if err != nil {
		return nil, fmt.Errorf("read MCP configuration: %w", err)
	}
	var current *db.MCPServer
	for _, m := range servers {
		if m.ID == id {
			current = m
			break
		}
	}
	if current == nil || !current.Enabled || current.Name != name {
		return nil, fmt.Errorf("MCP server %q is no longer enabled", name)
	}
	visible, err := a.pg.AgentVisible(a.agentID, "mcp")
	if err != nil {
		return nil, fmt.Errorf("check MCP authorization: %w", err)
	}
	for _, visibleID := range visible {
		if visibleID == id {
			return current, nil
		}
	}
	return nil, fmt.Errorf("MCP server %q is no longer assigned to this agent", name)
}

func (a *lazyMCPAccess) searchTool() actool.CoreTool {
	return actool.Build(actool.Spec{
		Name:        actool.SearchExtraToolsName,
		Description: "Find a deferred tool by exact name or keywords. For a server not loaded yet, first call load_mcp_server with its exact configured name.",
		Schema:      map[string]any{"type": "object", "properties": map[string]any{"query": map[string]any{"type": "string", "description": "Exact tool name or keywords"}}, "required": []any{"query"}},
		ReadOnly:    func(json.RawMessage) bool { return true },
		Permissions: func(context.Context, json.RawMessage, permission.Context) permission.Decision {
			return permission.Allowed()
		},
		Run: func(_ context.Context, in json.RawMessage, _ *actool.ToolContext) (actool.Result, error) {
			var args struct {
				Query string `json:"query"`
			}
			_ = json.Unmarshal(in, &args)
			q := strings.ToLower(strings.TrimSpace(args.Query))
			if q == "" {
				return actool.Errorf("query is required"), nil
			}
			a.mu.Lock()
			matches := make([]actool.CoreTool, 0)
			for name, t := range a.deferred {
				if t != nil && (a.unlock == nil || a.unlock.Has(name)) && strings.Contains(strings.ToLower(name+" "+t.Description()), q) {
					matches = append(matches, t)
				}
			}
			for _, tools := range a.loaded {
				for _, t := range tools {
					if (a.unlock == nil || a.unlock.Has(t.Name())) && strings.Contains(strings.ToLower(t.Name()+" "+t.Description()), q) {
						matches = append(matches, t)
					}
				}
			}
			a.mu.Unlock()
			if strings.HasPrefix(q, "select:") { // exact full-name lookup
				want := strings.TrimSpace(args.Query[len("select:"):])
				matches = matches[:0]
				a.mu.Lock()
				for name, t := range a.deferred {
					if name == want && t != nil && (a.unlock == nil || a.unlock.Has(name)) {
						matches = append(matches, t)
					}
				}
				for _, tools := range a.loaded {
					for _, t := range tools {
						if t.Name() == want && (a.unlock == nil || a.unlock.Has(t.Name())) {
							matches = append(matches, t)
						}
					}
				}
				a.mu.Unlock()
			}
			if len(matches) == 0 {
				return actool.Text("No matching tools. If the tool is on an assigned MCP, call load_mcp_server first."), nil
			}
			sort.Slice(matches, func(i, j int) bool { return matches[i].Name() < matches[j].Name() })
			var b strings.Builder
			for _, t := range matches {
				schema, _ := json.Marshal(t.InputSchema())
				fmt.Fprintf(&b, "\n## %s\n%s\nparams schema: %s\n", t.Name(), t.Description(), schema)
			}
			return actool.Text(b.String()), nil
		},
	})
}

func (a *lazyMCPAccess) executeTool() actool.CoreTool {
	return actool.Build(actool.Spec{
		Name:        actool.ExecuteExtraToolName,
		Description: "Invoke a deferred tool discovered via SearchExtraTools. The exact tool name must already be visible/unlocked; params must match its schema.",
		Schema:      map[string]any{"type": "object", "properties": map[string]any{"tool_name": map[string]any{"type": "string"}, "params": map[string]any{"type": "object"}}, "required": []any{"tool_name"}},
		Permissions: func(ctx context.Context, in json.RawMessage, pc permission.Context) permission.Decision {
			var args struct {
				ToolName string          `json:"tool_name"`
				Params   json.RawMessage `json:"params"`
			}
			if err := json.Unmarshal(in, &args); err != nil {
				return permission.Denied("invalid ExecuteExtraTool input: " + err.Error())
			}
			a.mu.Lock()
			t := a.deferred[args.ToolName]
			if t == nil {
				for _, tools := range a.loaded {
					for _, candidate := range tools {
						if candidate.Name() == args.ToolName {
							t = candidate
							break
						}
					}
					if t != nil {
						break
					}
				}
			}
			a.mu.Unlock()
			if t == nil {
				return permission.Denied("unknown or unloaded deferred tool " + args.ToolName)
			}
			if a.unlock != nil && !a.unlock.Has(args.ToolName) {
				return permission.Denied("deferred tool is not unlocked in this session: " + args.ToolName)
			}
			if len(args.Params) == 0 {
				args.Params = json.RawMessage("{}")
			}
			return t.CheckPermissions(ctx, args.Params, pc)
		},
		Run: func(ctx context.Context, in json.RawMessage, tc *actool.ToolContext) (actool.Result, error) {
			var args struct {
				ToolName string          `json:"tool_name"`
				Params   json.RawMessage `json:"params"`
			}
			if err := json.Unmarshal(in, &args); err != nil {
				return actool.Errorf("Error: " + err.Error()), nil
			}
			a.mu.Lock()
			t := a.deferred[args.ToolName]
			serverID := a.toolServer[args.ToolName]
			if t == nil {
				for _, tools := range a.loaded {
					for _, candidate := range tools {
						if candidate.Name() == args.ToolName {
							t = candidate
							break
						}
					}
					if t != nil {
						break
					}
				}
			}
			a.mu.Unlock()
			if t == nil {
				return actool.Errorf(fmt.Sprintf("Error: unknown tool %s; load its assigned MCP server first", args.ToolName)), nil
			}
			if a.unlock != nil && !a.unlock.Has(args.ToolName) {
				return actool.Errorf(fmt.Sprintf("Error: tool %s is not unlocked in this session", args.ToolName)), nil
			}
			if serverID != 0 {
				serverName := a.allowed[serverID]
				if _, err := a.authorizedServer(serverID, serverName); err != nil {
					return actool.Errorf("Error: " + err.Error()), nil
				}
			}
			params := args.Params
			if len(params) == 0 {
				params = json.RawMessage("{}")
			}
			if err := actool.ValidateInput(t.InputSchema(), params); err != nil {
				return actool.Errorf(fmt.Sprintf("Error: invalid params for %s: %v", args.ToolName, err)), nil
			}
			return t.Call(ctx, params, tc)
		},
	})
}

func (a *lazyMCPAccess) Close() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	var first error
	for _, c := range a.closers {
		if err := c.Close(); err != nil && first == nil {
			first = err
		}
	}
	a.closers = nil
	return first
}
