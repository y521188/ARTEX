package localstore

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// TaskDir is the per-task workspace: workspace/tasks/<id>.
func (s *Store) TaskDir(taskID int64) string {
	return filepath.Join(s.root, "workspace", "tasks", fmt.Sprint(taskID))
}

// EnsureTaskWorkspace creates the directories a task writes into:
//
//	report.md        the human-readable report (written later)
//	evidence/        screenshots, notes, proof files
//	http/            captured request/response pairs
//	screenshots/     page captures
//
// Creating it is idempotent, so tools can call it before every write.
func (s *Store) EnsureTaskWorkspace(taskID int64) (string, error) {
	root, err := os.OpenRoot(s.root)
	if err != nil {
		return "", err
	}
	defer root.Close()
	dir := filepath.Join("workspace", "tasks", fmt.Sprint(taskID))
	for _, sub := range []string{"", "evidence", "http", "screenshots"} {
		if err := root.MkdirAll(filepath.Join(dir, sub), 0o700); err != nil {
			return "", fmt.Errorf("create task workspace %s: %w", filepath.Join(dir, sub), err)
		}
	}
	return s.TaskDir(taskID), nil
}

// WriteReport writes report.md in the task workspace and returns its path.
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

// ReadReport reads a task's report.md, returning false when none exists yet.
func (s *Store) ReadReport(taskID int64) (string, bool, error) {
	f, err := s.OpenReport(taskID)
	if os.IsNotExist(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	defer f.Close()
	b, err := io.ReadAll(f)
	return string(b), err == nil, err
}

// OpenReport opens the task's report for streaming. The caller closes the file.
func (s *Store) OpenReport(taskID int64) (*os.File, error) {
	root, err := os.OpenRoot(s.root)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := root.Open(filepath.Join("workspace", "tasks", fmt.Sprint(taskID), "report.md"))
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	if !info.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("task report must be a regular file")
	}
	return f, nil
}

// replaceFile stages the data beside the destination so readers only see
// complete files.
func replaceFile(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".artex-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if _, err := f.Write(data); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
