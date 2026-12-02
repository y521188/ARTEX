package localstore

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func TestOpenCreatesLayout(t *testing.T) {
	root := filepath.Join(t.TempDir(), "项目 #100%")
	s, err := Open(root)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	for _, dir := range []string{"workspace", "workspace/tasks", "artifacts", "logs"} {
		if st, err := os.Stat(filepath.Join(root, dir)); err != nil || !st.IsDir() {
			t.Fatalf("expected directory %s: err=%v", dir, err)
		}
	}
	if st, err := os.Stat(filepath.Join(root, "artex.db")); err != nil || st.IsDir() {
		t.Fatalf("expected artex.db file: err=%v", err)
	}
	key, err := os.ReadFile(filepath.Join(root, "secret.key"))
	if err != nil {
		t.Fatalf("read secret.key: %v", err)
	}
	if len(key) != secretKeySize {
		t.Fatalf("secret.key is %d bytes, want %d", len(key), secretKeySize)
	}
	ctx := context.Background()
	first, err := s.db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := s.db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	var foreignKeys, version int
	var journalMode string
	if err := second.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&foreignKeys); err != nil || foreignKeys != 1 {
		t.Fatalf("foreign_keys = %d, %v", foreignKeys, err)
	}
	if err := second.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&journalMode); err != nil || journalMode != "wal" {
		t.Fatalf("journal_mode = %q, %v", journalMode, err)
	}
	if err := second.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != SchemaVersion {
		t.Fatalf("user_version = %d, %v", version, err)
	}

	st, err := s.Status(context.Background())
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if st.Root != root || st.ModelConfigured || st.Conversations != 0 {
		t.Fatalf("unexpected initial status: %+v", st)
	}
}

func TestAppendMessageRollsBackOnConversationUpdateFailure(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	c, err := s.CreateConversation(ctx, "test", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`CREATE TRIGGER reject_touch BEFORE UPDATE ON conversations
		BEGIN SELECT RAISE(ABORT, 'rejected'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AppendMessage(ctx, c.ID, "user", "test"); err == nil {
		t.Fatal("AppendMessage succeeded despite a failed conversation update")
	}
	messages, err := s.ListMessages(ctx, c.ID, 10)
	if err != nil || len(messages) != 0 {
		t.Fatalf("messages after rollback = %v, %v", messages, err)
	}
}

func TestConversationMessages(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()

	c, err := s.CreateConversation(ctx, "first", "")
	if err != nil {
		t.Fatalf("CreateConversation: %v", err)
	}
	if c.Agent != "main" {
		t.Fatalf("agent = %q, want main", c.Agent)
	}
	for _, body := range []string{"one", "two", "three"} {
		if _, err := s.AppendMessage(ctx, c.ID, "user", body); err != nil {
			t.Fatalf("AppendMessage(%s): %v", body, err)
		}
	}
	msgs, err := s.ListMessages(ctx, c.ID, 2)
	if err != nil {
		t.Fatalf("ListMessages: %v", err)
	}
	if len(msgs) != 2 || msgs[0].Content != "two" || msgs[1].Content != "three" {
		t.Fatalf("unexpected messages: %+v", msgs)
	}
	if _, err := s.GetConversation(ctx, c.ID); err != nil {
		t.Fatalf("GetConversation: %v", err)
	}
	if _, err := s.GetConversation(ctx, c.ID+999); err != ErrNotFound {
		t.Fatalf("missing conversation err = %v, want ErrNotFound", err)
	}
}

func TestToolCallsAndApprovals(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	c, _ := s.CreateConversation(ctx, "tools", "main")

	tc, err := s.CreateToolCall(ctx, c.ID, "shell", `{"cmd":"whoami"}`)
	if err != nil {
		t.Fatalf("CreateToolCall: %v", err)
	}
	if tc.Status != "pending" {
		t.Fatalf("status = %q, want pending", tc.Status)
	}
	if err := s.FinishToolCall(ctx, tc.ID, "desktop\\user", "done"); err != nil {
		t.Fatalf("FinishToolCall: %v", err)
	}
	if err := s.FinishToolCall(ctx, tc.ID, "", "bogus"); err == nil {
		t.Fatal("FinishToolCall accepted an invalid status")
	}

	a, err := s.CreateApproval(ctx, c.ID, &tc.ID, "run shell command")
	if err != nil {
		t.Fatalf("CreateApproval: %v", err)
	}
	pending, err := s.PendingApprovals(ctx, c.ID)
	if err != nil || len(pending) != 1 {
		t.Fatalf("PendingApprovals = %v, %v", pending, err)
	}
	if err := s.DecideApproval(ctx, a.ID, "approved"); err != nil {
		t.Fatalf("DecideApproval: %v", err)
	}
	if err := s.DecideApproval(ctx, a.ID, "denied"); err != ErrNotFound {
		t.Fatalf("second decision err = %v, want ErrNotFound", err)
	}
}

func TestTasksAndFindings(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()

	task, err := s.CreateTask(ctx, "example.com", "example.com")
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if _, err := s.AddFinding(ctx, task.ID, "SQL injection", "high", "search?q="); err != nil {
		t.Fatalf("AddFinding: %v", err)
	}
	if err := s.SetTaskStatus(ctx, task.ID, "done"); err != nil {
		t.Fatalf("SetTaskStatus: %v", err)
	}
	fs, err := s.ListFindings(ctx, task.ID)
	if err != nil || len(fs) != 1 || fs[0].Severity != "high" {
		t.Fatalf("ListFindings = %v, %v", fs, err)
	}
	st, err := s.Status(ctx)
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if st.Tasks != 1 || st.Findings != 1 {
		t.Fatalf("status counts = tasks %d findings %d", st.Tasks, st.Findings)
	}
}

func TestSecretsPersistAcrossReopen(t *testing.T) {
	root := t.TempDir()
	ctx := context.Background()
	s, err := Open(root)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := s.SetSecret(ctx, "llm.api_key", "sk-test-123456"); err != nil {
		t.Fatalf("SetSecret: %v", err)
	}
	// The database must not contain the plaintext.
	var raw []byte
	if err := s.db.QueryRow(`SELECT ciphertext FROM secrets WHERE name='llm.api_key'`).Scan(&raw); err != nil {
		t.Fatalf("read ciphertext: %v", err)
	}
	if bytes.Contains(raw, []byte("sk-test-123456")) {
		t.Fatal("api key stored in plaintext")
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	s2, err := Open(root)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer s2.Close()
	got, ok, err := s2.GetSecret(ctx, "llm.api_key")
	if err != nil || !ok || got != "sk-test-123456" {
		t.Fatalf("GetSecret = %q, %v, %v", got, ok, err)
	}
	if got, ok, _ := s2.GetSecret(ctx, "missing"); ok || got != "" {
		t.Fatalf("missing secret = %q, %v", got, ok)
	}
}

func TestTaskWorkspace(t *testing.T) {
	s := openTestStore(t)
	dir, err := s.EnsureTaskWorkspace(7)
	if err != nil {
		t.Fatalf("EnsureTaskWorkspace: %v", err)
	}
	for _, sub := range []string{"", "evidence", "http", "screenshots"} {
		if st, err := os.Stat(filepath.Join(dir, sub)); err != nil || !st.IsDir() {
			t.Fatalf("missing %s: %v", sub, err)
		}
	}
	path, err := s.WriteReport(7, "# Report\n")
	if err != nil {
		t.Fatalf("WriteReport: %v", err)
	}
	if path != filepath.Join(dir, "report.md") {
		t.Fatalf("report path = %s", path)
	}
	body, ok, err := s.ReadReport(7)
	if err != nil || !ok || body != "# Report\n" {
		t.Fatalf("ReadReport = %q, %v, %v", body, ok, err)
	}
	if _, ok, _ := s.ReadReport(8); ok {
		t.Fatal("ReadReport(8) reported a report")
	}
	if _, err := s.WriteReport(7, "# Updated\n"); err != nil {
		t.Fatalf("replace report: %v", err)
	}
	if body, ok, err := s.ReadReport(7); err != nil || !ok || body != "# Updated\n" {
		t.Fatalf("updated report = %q, %v, %v", body, ok, err)
	}
}
