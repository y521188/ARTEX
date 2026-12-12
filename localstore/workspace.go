package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ErrConflict is returned when a workspace already exists for a folder.
var ErrConflict = errors.New("local record already exists")

// Workspace is one folder the operator opened, plus the audit target recorded
// for it. Each workspace owns exactly one supervisor conversation: the thread
// the operator talks to while the agent's internal work stays out of the list.
type Workspace struct {
	ID                int64     `json:"id"`
	Name              string    `json:"name"`
	RootPath          string    `json:"root_path"`
	TargetKind        string    `json:"target_kind"`
	Target            string    `json:"target"`
	SupervisorID      int64     `json:"supervisor_id"`
	ConversationCount int       `json:"conversation_count"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
}

// CreateWorkspace registers a folder and opens its supervisor conversation in
// one transaction, so a workspace never exists without a thread to talk to.
func (s *Store) CreateWorkspace(ctx context.Context, name, rootPath, targetKind, target string) (*Workspace, *Conversation, error) {
	rootPath = strings.TrimSpace(rootPath)
	if rootPath == "" {
		return nil, nil, errors.New("folder path is required")
	}
	abs, err := filepath.Abs(rootPath)
	if err != nil {
		return nil, nil, fmt.Errorf("resolve folder path: %w", err)
	}
	// Opening a folder creates it when missing: the operator may point at a
	// source tree they are about to fetch, or a fresh evidence directory.
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, nil, fmt.Errorf("create workspace folder: %w", err)
	}
	abs, err = cleanRootPath(abs)
	if err != nil {
		return nil, nil, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = filepath.Base(abs)
	}
	ts := now()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx,
		`INSERT INTO workspaces(name, root_path, target_kind, target, created_at, updated_at) VALUES(?,?,?,?,?,?)`,
		name, abs, strings.TrimSpace(targetKind), strings.TrimSpace(target), ts, ts)
	if err != nil {
		if isUniqueViolation(err) {
			return nil, nil, ErrConflict
		}
		return nil, nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, nil, err
	}
	supRes, err := tx.ExecContext(ctx,
		`INSERT INTO conversations(title, agent, workspace_id, kind, created_at, updated_at) VALUES(?,?,?,?,?,?)`,
		name, "supervisor", id, "supervisor", ts, ts)
	if err != nil {
		return nil, nil, err
	}
	supID, err := supRes.LastInsertId()
	if err != nil {
		return nil, nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	w := &Workspace{
		ID: id, Name: name, RootPath: abs, TargetKind: strings.TrimSpace(targetKind),
		Target: strings.TrimSpace(target), SupervisorID: supID, ConversationCount: 1,
		CreatedAt: parseTime(ts), UpdatedAt: parseTime(ts),
	}
	sup := &Conversation{
		ID: supID, Title: name, Agent: "supervisor", WorkspaceID: id, Kind: "supervisor",
		CreatedAt: parseTime(ts), UpdatedAt: parseTime(ts),
	}
	return w, sup, nil
}

// GetWorkspace loads one workspace and its supervisor id.
func (s *Store) GetWorkspace(ctx context.Context, id int64) (*Workspace, error) {
	row := s.db.QueryRowContext(ctx, workspaceSelect+` WHERE w.id=?`, id)
	w, err := scanWorkspace(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return w, nil
}

// ListWorkspaces returns the newest workspaces first.
func (s *Store) ListWorkspaces(ctx context.Context) ([]Workspace, error) {
	rows, err := s.db.QueryContext(ctx, workspaceSelect+` ORDER BY w.id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Workspace{}
	for rows.Next() {
		w, err := scanWorkspace(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *w)
	}
	return out, rows.Err()
}

// UpdateWorkspace records the audit target (or a renamed workspace) and keeps
// the supervisor title in sync.
func (s *Store) UpdateWorkspace(ctx context.Context, id int64, name, targetKind, target string) (*Workspace, error) {
	w, err := s.GetWorkspace(ctx, id)
	if err != nil {
		return nil, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = w.Name
	}
	ts := now()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx,
		`UPDATE workspaces SET name=?, target_kind=?, target=?, updated_at=? WHERE id=?`,
		name, strings.TrimSpace(targetKind), strings.TrimSpace(target), ts, id)
	if err != nil {
		return nil, err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return nil, ErrNotFound
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE conversations SET title=?, updated_at=? WHERE workspace_id=? AND kind='supervisor'`, name, ts, id); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	w.Name, w.TargetKind, w.Target, w.UpdatedAt = name, strings.TrimSpace(targetKind), strings.TrimSpace(target), parseTime(ts)
	return w, nil
}

// DeleteWorkspace removes the workspace, its conversations and their messages.
// Files on disk are never touched: the folder belongs to the operator.
func (s *Store) DeleteWorkspace(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM workspaces WHERE id=?`, id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return ErrNotFound
	}
	return nil
}

// EnsureSupervisor returns the workspace's supervisor conversation, creating
// it if the row was lost. The partial unique index makes the create race-safe.
func (s *Store) EnsureSupervisor(ctx context.Context, workspaceID int64) (*Conversation, error) {
	var id int64
	err := s.db.QueryRowContext(ctx,
		`SELECT id FROM conversations WHERE workspace_id=? AND kind='supervisor' LIMIT 1`, workspaceID).Scan(&id)
	if err == nil {
		return s.GetConversation(ctx, id)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	w, err := s.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	ts := now()
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO conversations(title, agent, workspace_id, kind, created_at, updated_at) VALUES(?,?,?,?,?,?)`,
		w.Name, "supervisor", workspaceID, "supervisor", ts, ts)
	if err != nil {
		if !isUniqueViolation(err) {
			return nil, err
		}
		if err := s.db.QueryRowContext(ctx,
			`SELECT id FROM conversations WHERE workspace_id=? AND kind='supervisor' LIMIT 1`, workspaceID).Scan(&id); err != nil {
			return nil, err
		}
		return s.GetConversation(ctx, id)
	}
	id, err = res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return s.GetConversation(ctx, id)
}

const workspaceSelect = `
SELECT w.id, w.name, w.root_path, w.target_kind, w.target, w.created_at, w.updated_at,
	COALESCE((SELECT c.id FROM conversations c WHERE c.workspace_id=w.id AND c.kind='supervisor' LIMIT 1), 0),
	(SELECT count(*) FROM conversations c WHERE c.workspace_id=w.id)
FROM workspaces w`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanWorkspace(row rowScanner) (*Workspace, error) {
	var w Workspace
	var created, updated string
	if err := row.Scan(&w.ID, &w.Name, &w.RootPath, &w.TargetKind, &w.Target,
		&created, &updated, &w.SupervisorID, &w.ConversationCount); err != nil {
		return nil, err
	}
	w.CreatedAt, w.UpdatedAt = parseTime(created), parseTime(updated)
	return &w, nil
}

func cleanRootPath(rootPath string) (string, error) {
	rootPath = strings.TrimSpace(rootPath)
	if rootPath == "" {
		return "", errors.New("folder path is required")
	}
	abs, err := filepath.Abs(rootPath)
	if err != nil {
		return "", fmt.Errorf("resolve folder path: %w", err)
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", fmt.Errorf("folder is not accessible: %w", err)
	}
	if !info.IsDir() {
		return "", errors.New("folder path is not a directory")
	}
	return abs, nil
}

func isUniqueViolation(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "unique constraint failed")
}
