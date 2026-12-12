package localstore

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestWorkspaceLifecycle(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	folder := filepath.Join(t.TempDir(), "new", "acme-source")

	ws, sup, err := s.CreateWorkspace(ctx, "Acme", folder, "domain", "acme.test")
	if err != nil {
		t.Fatalf("CreateWorkspace: %v", err)
	}
	if ws.SupervisorID != sup.ID || sup.Kind != "supervisor" || sup.WorkspaceID != ws.ID {
		t.Fatalf("supervisor = %+v, workspace = %+v", sup, ws)
	}
	if info, err := os.Stat(folder); err != nil || !info.IsDir() {
		t.Fatalf("workspace folder was not created: %v", err)
	}
	if sup.Agent != "supervisor" || sup.Title != "Acme" {
		t.Fatalf("supervisor agent/title = %q/%q", sup.Agent, sup.Title)
	}

	again, err := s.EnsureSupervisor(ctx, ws.ID)
	if err != nil || again.ID != sup.ID {
		t.Fatalf("EnsureSupervisor = %+v, %v", again, err)
	}

	list, err := s.ListWorkspaces(ctx)
	if err != nil || len(list) != 1 || list[0].SupervisorID != sup.ID || list[0].ConversationCount != 1 {
		t.Fatalf("ListWorkspaces = %+v, %v", list, err)
	}

	updated, err := s.UpdateWorkspace(ctx, ws.ID, "", "app", "Acme Desktop")
	if err != nil {
		t.Fatalf("UpdateWorkspace: %v", err)
	}
	if updated.Name != "Acme" || updated.TargetKind != "app" || updated.Target != "Acme Desktop" {
		t.Fatalf("updated workspace = %+v", updated)
	}
	renamed, err := s.GetConversation(ctx, sup.ID)
	if err != nil || renamed.Title != "Acme" || renamed.Kind != "supervisor" {
		t.Fatalf("supervisor after update = %+v, %v", renamed, err)
	}

	if _, err := s.AppendMessage(ctx, sup.ID, "user", "hello"); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	if err := s.DeleteWorkspace(ctx, ws.ID); err != nil {
		t.Fatalf("DeleteWorkspace: %v", err)
	}
	if _, err := s.GetWorkspace(ctx, ws.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetWorkspace after delete = %v", err)
	}
	if _, err := s.GetConversation(ctx, sup.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("supervisor survived workspace delete: %v", err)
	}
}

func TestWorkspaceDuplicateFolder(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	folder := t.TempDir()
	if _, _, err := s.CreateWorkspace(ctx, "", folder, "", ""); err != nil {
		t.Fatalf("first create: %v", err)
	}
	if _, _, err := s.CreateWorkspace(ctx, "dup", folder, "", ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate folder error = %v, want ErrConflict", err)
	}
}

func TestMigrationFromV1(t *testing.T) {
	root := t.TempDir()
	dbPath := filepath.Join(root, "artex.db")
	raw, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("open v1 database: %v", err)
	}
	if _, err := raw.ExecContext(context.Background(), schemaSQL); err != nil {
		t.Fatalf("apply v1 schema: %v", err)
	}
	if _, err := raw.ExecContext(context.Background(),
		`INSERT INTO conversations(title, agent, created_at, updated_at) VALUES('legacy','main','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("insert v1 conversation: %v", err)
	}
	if _, err := raw.ExecContext(context.Background(), `PRAGMA user_version=1`); err != nil {
		t.Fatalf("set v1 version: %v", err)
	}
	raw.Close()

	s, err := Open(root)
	if err != nil {
		t.Fatalf("Open upgraded database: %v", err)
	}
	defer s.Close()
	ctx := context.Background()
	var version int
	if err := s.db.QueryRowContext(ctx, `PRAGMA user_version`).Scan(&version); err != nil || version != SchemaVersion {
		t.Fatalf("user_version = %d, %v", version, err)
	}
	legacy, err := s.GetConversation(ctx, 1)
	if err != nil || legacy.Kind != "chat" || legacy.WorkspaceID != 0 {
		t.Fatalf("legacy conversation = %+v, %v", legacy, err)
	}
	ws, _, err := s.CreateWorkspace(ctx, "", t.TempDir(), "repo", "org/repo")
	if err != nil || ws.ID == 0 {
		t.Fatalf("CreateWorkspace after upgrade = %+v, %v", ws, err)
	}
}
