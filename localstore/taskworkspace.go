package localstore

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
)

// TaskDir is the on-disk home of one local task's evidence and report.
func (s *Store) TaskDir(taskID int64) string {
	return filepath.Join(s.WorkspaceDir(), "tasks", strconv.FormatInt(taskID, 10))
}

// reportPath is where a task's Markdown report lives. Reports are ordinary
// files next to the task's evidence, so the operator can open them with any
// editor even if the app is closed.
func (s *Store) reportPath(taskID int64) string {
	return filepath.Join(s.TaskDir(taskID), "report.md")
}

// EnsureTaskWorkspace creates the task folder tree and returns its root.
func (s *Store) EnsureTaskWorkspace(taskID int64) (string, error) {
	dir := s.TaskDir(taskID)
	for _, sub := range []string{"", "evidence", "http", "screenshots"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			return "", fmt.Errorf("create task workspace %s: %w", sub, err)
		}
	}
	return dir, nil
}

// WriteReport atomically replaces a task's report and returns its path.
func (s *Store) WriteReport(taskID int64, markdown string) (string, error) {
	dir, err := s.EnsureTaskWorkspace(taskID)
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, "report.md")
	if err := replaceFile(path, []byte(markdown)); err != nil {
		return "", fmt.Errorf("write report: %w", err)
	}
	return path, nil
}

// ReadReport returns a task's report. ok is false when no report exists yet.
func (s *Store) ReadReport(taskID int64) (string, bool, error) {
	b, err := os.ReadFile(s.reportPath(taskID))
	if errors.Is(err, os.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return string(b), true, nil
}

// OpenReport opens a task's report for streaming. A missing report returns
// os.ErrNotExist so the HTTP layer can answer 404.
func (s *Store) OpenReport(taskID int64) (io.ReadSeekCloser, error) {
	return os.Open(s.reportPath(taskID))
}
