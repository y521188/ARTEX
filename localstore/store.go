// Package localstore is the on-disk state of the single-user local agent: one
// SQLite database plus a workspace directory tree.
//
// It deliberately has no dependency on PostgreSQL or on package db. The local
// agent is a separate runtime: it must start from a freshly downloaded exe with
// no database server, no Docker, and no configuration file.
//
// Layout under the root directory:
//
//	artex.db                    SQLite database (WAL)
//	secret.key                  32-byte AES-256 key for secrets in artex.db
//	workspace/tasks/<id>/       per-task evidence, reports, captures
//	artifacts/                  shared exports and generated files
//	logs/                       local agent logs
package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// SchemaVersion is the current schema version, stored in PRAGMA user_version.
// Bump it and add a branch in migrate when the table layout changes.
const SchemaVersion = 2

const schemaSQL = `
CREATE TABLE IF NOT EXISTS settings (
	key        TEXT PRIMARY KEY,
	value      TEXT NOT NULL DEFAULT '',
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS secrets (
	name       TEXT PRIMARY KEY,
	ciphertext BLOB NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	title      TEXT NOT NULL DEFAULT '',
	agent      TEXT NOT NULL DEFAULT 'main',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	role            TEXT NOT NULL,
	content         TEXT NOT NULL,
	created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS tool_calls (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	name            TEXT NOT NULL,
	arguments       TEXT NOT NULL DEFAULT '{}',
	result          TEXT NOT NULL DEFAULT '',
	status          TEXT NOT NULL DEFAULT 'pending',
	created_at      TEXT NOT NULL,
	finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_conversation ON tool_calls(conversation_id, id);

CREATE TABLE IF NOT EXISTS approvals (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	tool_call_id    INTEGER REFERENCES tool_calls(id) ON DELETE SET NULL,
	request         TEXT NOT NULL,
	decision        TEXT NOT NULL DEFAULT 'pending',
	created_at      TEXT NOT NULL,
	decided_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_approvals_pending ON approvals(decision, id);

CREATE TABLE IF NOT EXISTS tasks (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	title      TEXT NOT NULL,
	target     TEXT NOT NULL DEFAULT '',
	status     TEXT NOT NULL DEFAULT 'open',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS findings (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
	title      TEXT NOT NULL,
	severity   TEXT NOT NULL DEFAULT 'info',
	summary    TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_findings_task ON findings(task_id, id);
`

// Store owns the local SQLite database and the workspace tree.
type Store struct {
	db        *sql.DB
	root      string
	secretKey []byte
}

// Conversation is one chat thread with the local agent. WorkspaceID is 0 for
// legacy threads that predate folder workspaces; Kind is "chat" by default and
// "supervisor" for the one thread a workspace opens on.
type Conversation struct {
	ID          int64
	Title       string
	Agent       string
	WorkspaceID int64
	Kind        string
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

// Message is one user/assistant/tool turn inside a conversation.
type Message struct {
	ID             int64
	ConversationID int64
	Role           string
	Content        string
	CreatedAt      time.Time
}

// ToolCall records one tool invocation the agent requested. Result stays empty
// until the call finishes; Status is pending, done, error or denied.
type ToolCall struct {
	ID             int64
	ConversationID int64
	Name           string
	Arguments      string
	Result         string
	Status         string
	CreatedAt      time.Time
	FinishedAt     *time.Time
}

// Approval is a pending/decided permission request for a tool call.
type Approval struct {
	ID             int64
	ConversationID int64
	ToolCallID     *int64
	Request        string
	Decision       string
	CreatedAt      time.Time
	DecidedAt      *time.Time
}

// Task is a local penetration-testing engagement.
type Task struct {
	ID        int64     `json:"id"`
	Title     string    `json:"title"`
	Target    string    `json:"target"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Finding is a confirmed (or suspected) issue attached to a task.
type Finding struct {
	ID        int64     `json:"id"`
	TaskID    int64     `json:"task_id"`
	Title     string    `json:"title"`
	Severity  string    `json:"severity"`
	Summary   string    `json:"summary"`
	CreatedAt time.Time `json:"created_at"`
}

// Status is the summary the local HTTP API serves to the onboarding page.
type Status struct {
	Root            string `json:"root"`
	DBPath          string `json:"db_path"`
	WorkspaceDir    string `json:"workspace_dir"`
	Conversations   int    `json:"conversations"`
	Workspaces      int    `json:"workspaces"`
	Tasks           int    `json:"tasks"`
	Findings        int    `json:"findings"`
	ModelConfigured bool   `json:"model_configured"`
	Provider        string `json:"provider"`
	Model           string `json:"model"`
}

const timeLayout = time.RFC3339Nano

func now() string { return time.Now().UTC().Format(timeLayout) }

func parseTime(v string) time.Time {
	t, err := time.Parse(timeLayout, v)
	if err != nil {
		return time.Time{}
	}
	return t
}

// Open creates (if needed) the root directory, the SQLite database and the
// workspace tree, then applies the schema.
func Open(root string) (*Store, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("resolve local data directory: %w", err)
	}
	root = abs
	for _, dir := range []string{
		root,
		filepath.Join(root, "workspace"),
		filepath.Join(root, "workspace", "tasks"),
		filepath.Join(root, "artifacts"),
		filepath.Join(root, "logs"),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("create %s: %w", dir, err)
		}
	}
	dbPath := filepath.Join(root, "artex.db")
	// A file URI preserves literal # and % in the path. Connection settings
	// apply to every pool connection. Immediate transactions serialize writers.
	uri := url.URL{Scheme: "file", Path: filepath.ToSlash(dbPath)}
	if !strings.HasPrefix(uri.Path, "/") {
		uri.Path = "/" + uri.Path
	}
	uri.RawQuery = "_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_txlock=immediate"
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, fmt.Errorf("open local database: %w", err)
	}
	// One writer plus a few readers is ample for a single-user agent, and it
	// keeps SQLite's "database is locked" retries short.
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(4)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, fmt.Errorf("open local database %s: %w", dbPath, err)
	}
	s := &Store{db: db, root: root}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

// migrate commits schema changes and their version together.
func (s *Store) migrate() error {
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin local schema migration: %w", err)
	}
	defer tx.Rollback()
	var version int
	if err := tx.QueryRowContext(ctx, `PRAGMA user_version`).Scan(&version); err != nil {
		return fmt.Errorf("read schema version: %w", err)
	}
	if version > SchemaVersion {
		return fmt.Errorf("local database schema is version %d, this build understands %d (downgrade blocked)", version, SchemaVersion)
	}
	if version == 0 {
		if _, err := tx.ExecContext(ctx, schemaSQL); err != nil {
			return fmt.Errorf("apply local schema: %w", err)
		}
		version = 1
	}
	if version < 2 {
		for _, stmt := range []string{
			`CREATE TABLE IF NOT EXISTS workspaces (
				id          INTEGER PRIMARY KEY AUTOINCREMENT,
				name        TEXT NOT NULL DEFAULT '',
				root_path   TEXT NOT NULL UNIQUE,
				target_kind TEXT NOT NULL DEFAULT '',
				target      TEXT NOT NULL DEFAULT '',
				created_at  TEXT NOT NULL,
				updated_at  TEXT NOT NULL
			)`,
			`ALTER TABLE conversations ADD COLUMN workspace_id INTEGER REFERENCES workspaces(id) ON DELETE CASCADE`,
			`ALTER TABLE conversations ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'`,
			`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_supervisor
				ON conversations(workspace_id) WHERE kind='supervisor'`,
		} {
			if _, err := tx.ExecContext(ctx, stmt); err != nil {
				return fmt.Errorf("apply local schema v2: %w", err)
			}
		}
	}
	// Always record the version once the schema is up to date, so a v1 database
	// that was just upgraded is not re-migrated on the next start.
	if _, err := tx.ExecContext(ctx, fmt.Sprintf(`PRAGMA user_version=%d`, SchemaVersion)); err != nil {
		return fmt.Errorf("record schema version: %w", err)
	}
	// The same writer lock protects first-time key creation across processes.
	key, err := loadOrCreateSecretKey(s.root)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit local schema migration: %w", err)
	}
	s.secretKey = key
	return nil
}

// Close releases the database handle.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

func (s *Store) Root() string         { return s.root }
func (s *Store) DBPath() string       { return filepath.Join(s.root, "artex.db") }
func (s *Store) WorkspaceDir() string { return filepath.Join(s.root, "workspace") }

// CreateConversation starts a new chat thread.
func (s *Store) CreateConversation(ctx context.Context, title, agent string) (*Conversation, error) {
	if strings.TrimSpace(agent) == "" {
		agent = "main"
	}
	ts := now()
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO conversations(title, agent, created_at, updated_at) VALUES(?,?,?,?)`,
		title, agent, ts, ts)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return &Conversation{ID: id, Title: title, Agent: agent, CreatedAt: parseTime(ts), UpdatedAt: parseTime(ts)}, nil
}

// GetConversation loads one thread by id.
func (s *Store) GetConversation(ctx context.Context, id int64) (*Conversation, error) {
	var c Conversation
	var created, updated string
	err := s.db.QueryRowContext(ctx,
		`SELECT id, title, agent, COALESCE(workspace_id,0), kind, created_at, updated_at FROM conversations WHERE id=?`, id).
		Scan(&c.ID, &c.Title, &c.Agent, &c.WorkspaceID, &c.Kind, &created, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	c.CreatedAt, c.UpdatedAt = parseTime(created), parseTime(updated)
	return &c, nil
}

// ListConversations returns the newest threads first.
func (s *Store) ListConversations(ctx context.Context, limit int) ([]Conversation, error) {
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, title, agent, COALESCE(workspace_id,0), kind, created_at, updated_at
		 FROM conversations ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Conversation, 0, limit)
	for rows.Next() {
		var c Conversation
		var created, updated string
		if err := rows.Scan(&c.ID, &c.Title, &c.Agent, &c.WorkspaceID, &c.Kind, &created, &updated); err != nil {
			return nil, err
		}
		c.CreatedAt, c.UpdatedAt = parseTime(created), parseTime(updated)
		out = append(out, c)
	}
	return out, rows.Err()
}

// AppendMessage adds a message and bumps the thread's updated_at.
func (s *Store) AppendMessage(ctx context.Context, conversationID int64, role, content string) (*Message, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	ts := now()
	res, err := tx.ExecContext(ctx,
		`INSERT INTO messages(conversation_id, role, content, created_at) VALUES(?,?,?,?)`,
		conversationID, role, content, ts)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE conversations SET updated_at=? WHERE id=?`, ts, conversationID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &Message{ID: id, ConversationID: conversationID, Role: role, Content: content, CreatedAt: parseTime(ts)}, nil
}

// ListMessages returns the last limit messages in chronological order.
func (s *Store) ListMessages(ctx context.Context, conversationID int64, limit int) ([]Message, error) {
	if limit <= 0 || limit > 5000 {
		limit = 200
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, conversation_id, role, content, created_at FROM messages WHERE conversation_id=? ORDER BY id DESC LIMIT ?`,
		conversationID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Message, 0, limit)
	for rows.Next() {
		var m Message
		var created string
		if err := rows.Scan(&m.ID, &m.ConversationID, &m.Role, &m.Content, &created); err != nil {
			return nil, err
		}
		m.CreatedAt = parseTime(created)
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, nil
}

// CreateToolCall records a pending tool invocation.
func (s *Store) CreateToolCall(ctx context.Context, conversationID int64, name, arguments string) (*ToolCall, error) {
	if strings.TrimSpace(arguments) == "" {
		arguments = "{}"
	}
	ts := now()
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO tool_calls(conversation_id, name, arguments, status, created_at) VALUES(?,?,?,?,?)`,
		conversationID, name, arguments, "pending", ts)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return &ToolCall{ID: id, ConversationID: conversationID, Name: name, Arguments: arguments, Status: "pending", CreatedAt: parseTime(ts)}, nil
}

// FinishToolCall stores the result and terminal status (done, error, denied).
func (s *Store) FinishToolCall(ctx context.Context, id int64, result, status string) error {
	switch status {
	case "done", "error", "denied":
	default:
		return fmt.Errorf("invalid tool call status %q", status)
	}
	ts := now()
	res, err := s.db.ExecContext(ctx,
		`UPDATE tool_calls SET result=?, status=?, finished_at=? WHERE id=?`, result, status, ts, id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return ErrNotFound
	}
	return nil
}

// CreateApproval queues a permission request for the operator.
func (s *Store) CreateApproval(ctx context.Context, conversationID int64, toolCallID *int64, request string) (*Approval, error) {
	ts := now()
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO approvals(conversation_id, tool_call_id, request, decision, created_at) VALUES(?,?,?,?,?)`,
		conversationID, toolCallID, request, "pending", ts)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return &Approval{ID: id, ConversationID: conversationID, ToolCallID: toolCallID, Request: request, Decision: "pending", CreatedAt: parseTime(ts)}, nil
}

// DecideApproval records approved or denied. Deciding twice is an error rather
// than silently overwriting the first answer.
func (s *Store) DecideApproval(ctx context.Context, id int64, decision string) error {
	switch decision {
	case "approved", "denied":
	default:
		return fmt.Errorf("invalid approval decision %q", decision)
	}
	ts := now()
	res, err := s.db.ExecContext(ctx,
		`UPDATE approvals SET decision=?, decided_at=? WHERE id=? AND decision='pending'`, decision, ts, id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return ErrNotFound
	}
	return nil
}

// PendingApprovals lists unanswered requests, oldest first.
func (s *Store) PendingApprovals(ctx context.Context, conversationID int64) ([]Approval, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, conversation_id, tool_call_id, request, decision, created_at FROM approvals
		 WHERE conversation_id=? AND decision='pending' ORDER BY id`, conversationID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Approval
	for rows.Next() {
		var a Approval
		var created string
		var toolCall sql.NullInt64
		if err := rows.Scan(&a.ID, &a.ConversationID, &toolCall, &a.Request, &a.Decision, &created); err != nil {
			return nil, err
		}
		if toolCall.Valid {
			a.ToolCallID = &toolCall.Int64
		}
		a.CreatedAt = parseTime(created)
		out = append(out, a)
	}
	return out, rows.Err()
}

// CreateTask starts a local engagement.
func (s *Store) CreateTask(ctx context.Context, title, target string) (*Task, error) {
	ts := now()
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO tasks(title, target, status, created_at, updated_at) VALUES(?,?,?,?,?)`,
		title, target, "open", ts, ts)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return &Task{ID: id, Title: title, Target: target, Status: "open", CreatedAt: parseTime(ts), UpdatedAt: parseTime(ts)}, nil
}

// SetTaskStatus updates a task's lifecycle state.
func (s *Store) SetTaskStatus(ctx context.Context, id int64, status string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE tasks SET status=?, updated_at=? WHERE id=?`, status, now(), id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return ErrNotFound
	}
	return nil
}

// GetTask loads one task by ID.
func (s *Store) GetTask(ctx context.Context, id int64) (*Task, error) {
	var t Task
	var created, updated string
	err := s.db.QueryRowContext(ctx,
		`SELECT id, title, target, status, created_at, updated_at FROM tasks WHERE id=?`, id).
		Scan(&t.ID, &t.Title, &t.Target, &t.Status, &created, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	t.CreatedAt, t.UpdatedAt = parseTime(created), parseTime(updated)
	return &t, nil
}

// ListTasks returns newest tasks first.
func (s *Store) ListTasks(ctx context.Context, limit int) ([]Task, error) {
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, title, target, status, created_at, updated_at FROM tasks ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Task, 0, limit)
	for rows.Next() {
		var t Task
		var created, updated string
		if err := rows.Scan(&t.ID, &t.Title, &t.Target, &t.Status, &created, &updated); err != nil {
			return nil, err
		}
		t.CreatedAt, t.UpdatedAt = parseTime(created), parseTime(updated)
		out = append(out, t)
	}
	return out, rows.Err()
}

// AddFinding stores a finding under a task.
func (s *Store) AddFinding(ctx context.Context, taskID int64, title, severity, summary string) (*Finding, error) {
	if strings.TrimSpace(severity) == "" {
		severity = "info"
	}
	ts := now()
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO findings(task_id, title, severity, summary, created_at) VALUES(?,?,?,?,?)`,
		taskID, title, severity, summary, ts)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return &Finding{ID: id, TaskID: taskID, Title: title, Severity: severity, Summary: summary, CreatedAt: parseTime(ts)}, nil
}

// ListFindings returns a task's findings, newest first.
func (s *Store) ListFindings(ctx context.Context, taskID int64) ([]Finding, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, task_id, title, severity, summary, created_at FROM findings WHERE task_id=? ORDER BY id DESC`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Finding{}
	for rows.Next() {
		var f Finding
		var created string
		if err := rows.Scan(&f.ID, &f.TaskID, &f.Title, &f.Severity, &f.Summary, &created); err != nil {
			return nil, err
		}
		f.CreatedAt = parseTime(created)
		out = append(out, f)
	}
	return out, rows.Err()
}

// SetSetting stores a non-secret setting (provider, model, base URL, ...).
func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO settings(key, value, updated_at) VALUES(?,?,?)
		 ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
		key, value, now())
	return err
}

// GetSetting reads a setting; the bool is false when it was never stored.
func (s *Store) GetSetting(ctx context.Context, key string) (string, bool, error) {
	var value string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE key=?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return value, true, nil
}

// SetSecret encrypts plaintext with the local AES-256-GCM key and upserts it.
func (s *Store) SetSecret(ctx context.Context, name, plaintext string) error {
	ciphertext, err := seal(s.secretKey, plaintext)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO secrets(name, ciphertext, updated_at) VALUES(?,?,?)
		 ON CONFLICT(name) DO UPDATE SET ciphertext=excluded.ciphertext, updated_at=excluded.updated_at`,
		name, ciphertext, now())
	return err
}

// GetSecret decrypts a stored secret; the bool is false when absent.
func (s *Store) GetSecret(ctx context.Context, name string) (string, bool, error) {
	var ciphertext []byte
	err := s.db.QueryRowContext(ctx, `SELECT ciphertext FROM secrets WHERE name=?`, name).Scan(&ciphertext)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	plaintext, err := openSealed(s.secretKey, ciphertext)
	if err != nil {
		return "", false, fmt.Errorf("decrypt secret %q: %w", name, err)
	}
	return plaintext, true, nil
}

// DeleteSecret removes a stored secret.
func (s *Store) DeleteSecret(ctx context.Context, name string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM secrets WHERE name=?`, name)
	return err
}

// Status summarises the local store for the onboarding page.
func (s *Store) Status(ctx context.Context) (Status, error) {
	st := Status{Root: s.root, DBPath: s.DBPath(), WorkspaceDir: s.WorkspaceDir()}
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM conversations`).Scan(&st.Conversations); err != nil {
		return st, err
	}
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM workspaces`).Scan(&st.Workspaces); err != nil {
		return st, err
	}
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM tasks`).Scan(&st.Tasks); err != nil {
		return st, err
	}
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM findings`).Scan(&st.Findings); err != nil {
		return st, err
	}
	cfg, err := s.LoadModelConfig(ctx)
	if err != nil {
		return st, err
	}
	st.Provider, st.Model = cfg.Provider, cfg.Model
	st.ModelConfigured = cfg.Provider != "" && cfg.APIKey != ""
	return st, nil
}

// ErrNotFound is returned when a row addressed by id does not exist.
var ErrNotFound = errors.New("local record not found")
