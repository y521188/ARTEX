package server

import (
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"

	"github.com/Autumn-27/artex/db"
	"github.com/Autumn-27/norma/permission"
	actool "github.com/Autumn-27/norma/tool"
)

func TestLazyMCPAccessDoesNotConnectUntilRequested(t *testing.T) {
	called := false
	a := newLazyMCPAccess(nil, 1, nil, nil, nil, nil, func(context.Context, *db.MCPServer) ([]actool.CoreTool, io.Closer, error) {
		called = true
		return nil, nil, nil
	})
	for _, tool := range a.tools() {
		_ = tool.InputSchema()
	}
	if called {
		t.Fatal("listing the lazy access tools must not connect an MCP")
	}
}

func TestLazyMCPAccessSearchExecuteDeferredTools(t *testing.T) {
	echo := actool.Build(actool.Spec{
		Name: "mcp__assigned__echo", Description: "Echo a message",
		Schema: map[string]any{"type": "object", "properties": map[string]any{"message": map[string]any{"type": "string"}}, "required": []any{"message"}},
		Permissions: func(context.Context, json.RawMessage, permission.Context) permission.Decision {
			return permission.Allowed()
		},
		Run: func(_ context.Context, in json.RawMessage, _ *actool.ToolContext) (actool.Result, error) {
			return actool.Text(string(in)), nil
		},
	})
	unlock := actool.NewUnlockSet(echo.Name())
	a := newLazyMCPAccess(nil, 1, nil, []string{echo.Name()}, []actool.CoreTool{echo}, unlock, nil)
	search, execute := a.searchTool(), a.executeTool()
	result, err := search.Call(context.Background(), json.RawMessage(`{"query":"echo"}`), nil)
	if err != nil || !strings.Contains(result.Flatten(), echo.Name()) || !strings.Contains(result.Flatten(), `"message"`) {
		t.Fatalf("search result = %q, err=%v", result.Flatten(), err)
	}
	result, err = execute.Call(context.Background(), json.RawMessage(`{"tool_name":"mcp__assigned__echo","params":{"message":"ok"}}`), nil)
	if err != nil || !strings.Contains(result.Flatten(), `"message":"ok"`) {
		t.Fatalf("execute result = %q, err=%v", result.Flatten(), err)
	}
}

func TestLazyMCPExecutePreservesUnderlyingApproval(t *testing.T) {
	task := actool.Build(actool.Spec{
		Name: "mcp__assigned__submit", Description: "Submit a change",
		Schema: map[string]any{"type": "object"},
		Permissions: func(context.Context, json.RawMessage, permission.Context) permission.Decision {
			return permission.AskUser("confirm submit")
		},
		Run: func(context.Context, json.RawMessage, *actool.ToolContext) (actool.Result, error) {
			return actool.Text("submitted"), nil
		},
	})
	unlock := actool.NewUnlockSet(task.Name())
	a := newLazyMCPAccess(nil, 1, nil, []string{task.Name()}, []actool.CoreTool{task}, unlock, nil)
	decision := a.executeTool().CheckPermissions(context.Background(), json.RawMessage(`{"tool_name":"mcp__assigned__submit","params":{}}`), permission.Context{})
	if decision.Behavior != permission.Ask || decision.Message != "confirm submit" {
		t.Fatalf("ExecuteExtraTool decision = %#v, want ask confirm submit", decision)
	}
}

func TestLazyMCPAccessRejectsUnknownServerWithoutConnecting(t *testing.T) {
	called := false
	a := newLazyMCPAccess(nil, 1, nil, nil, nil, nil, func(context.Context, *db.MCPServer) ([]actool.CoreTool, io.Closer, error) {
		called = true
		return nil, nil, nil
	})
	result, err := a.load(context.Background(), "not-assigned")
	if err == nil || !strings.Contains(err.Error(), "not enabled and assigned") {
		t.Fatalf("load error = %v", err)
	}
	if called || result != nil {
		t.Fatal("unknown server must be rejected before invoking the connector")
	}
}
