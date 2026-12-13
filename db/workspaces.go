package db

import (
	"database/sql"
	"net/url"
	"strings"
	"time"
)

// Workspace is one audit target (usually a domain) and the sidebar's top-level
// group. Conversations and tasks may be attached to a workspace so the console
// reads as "one target = one workspace" instead of "one agent = one list".
type Workspace struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Target      string `json:"target"`
	TargetType  string `json:"target_type"`
	Description string `json:"description"`
	// RootPath is the optional local folder the workspace is anchored to. When
	// set, chat agents run with it as their file root (materials land there).
	RootPath string `json:"root_path"`
	// Counts are computed on list; they let the sidebar show per-workspace totals.
	ConversationCount int       `json:"conversation_count"`
	TaskCount         int       `json:"task_count"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
}

const workspaceCols = `id, name, target, target_type, description, root_path, created_at, updated_at`

// NormalizeWorkspaceTarget accepts a pasted URL, "host:port", a bare host, or an
// IP and returns (target, target_type) with the URL stripped to its host. Empty
// input stays empty (an untargeted bucket such as "常规讨论").
func NormalizeWorkspaceTarget(raw string) (string, string) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", "none"
	}
	withScheme := s
	if !strings.Contains(s, "://") {
		withScheme = "https://" + s
	}
	if u, err := url.Parse(withScheme); err == nil && u.Host != "" {
		host := strings.ToLower(strings.TrimSuffix(u.Host, "."))
		t := "domain"
		if u.Scheme != "" && !strings.Contains(strings.ToLower(s), "://") {
			t = "domain"
		}
		if strings.ContainsAny(host, "[]:") {
			t = "ip"
		}
		return host, t
	}
	return strings.ToLower(s), "domain"
}

func scanWorkspace(row interface{ Scan(...any) error }) (Workspace, error) {
	var w Workspace
	err := row.Scan(&w.ID, &w.Name, &w.Target, &w.TargetType, &w.Description, &w.RootPath, &w.CreatedAt, &w.UpdatedAt)
	return w, err
}

// CreateWorkspace inserts a workspace. name defaults to the target when empty.
func (d *DB) CreateWorkspace(name, target, description, rootPath string) (*Workspace, error) {
	target, targetType := NormalizeWorkspaceTarget(target)
	name = strings.TrimSpace(name)
	if name == "" {
		name = target
	}
	if name == "" {
		name = "未命名工作区"
	}
	if strings.TrimSpace(description) == "" {
		description = ""
	}
	w, err := scanWorkspace(d.QueryRow(`
INSERT INTO workspaces(name, target, target_type, description, root_path) VALUES ($1,$2,$3,$4,$5)
RETURNING `+workspaceCols, name, target, targetType, strings.TrimSpace(description), strings.TrimSpace(rootPath)))
	if err != nil {
		return nil, err
	}
	return &w, nil
}

// ListWorkspaces returns workspaces newest-activity first with their counts.
// Counts skip soft-deleted tasks so an archived task does not inflate the total.
func (d *DB) ListWorkspaces() ([]*Workspace, error) {
	rows, err := d.Query(`
SELECT ` + workspaceCols + `,
       (SELECT count(*) FROM conversations c WHERE c.workspace_id = workspaces.id),
       (SELECT count(*) FROM tasks t WHERE t.workspace_id = workspaces.id AND t.deleted_at IS NULL)
FROM workspaces
ORDER BY updated_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Workspace{}
	for rows.Next() {
		var w Workspace
		if err := rows.Scan(&w.ID, &w.Name, &w.Target, &w.TargetType, &w.Description, &w.RootPath, &w.CreatedAt, &w.UpdatedAt,
			&w.ConversationCount, &w.TaskCount); err != nil {
			return nil, err
		}
		out = append(out, &w)
	}
	return out, rows.Err()
}

// GetWorkspace returns one workspace (nil, nil when absent).
func (d *DB) GetWorkspace(id int64) (*Workspace, error) {
	w, err := scanWorkspace(d.QueryRow(`SELECT `+workspaceCols+` FROM workspaces WHERE id=$1`, id))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &w, nil
}

// UpdateWorkspace changes name/target/description/root_path; a nil pointer leaves
// the field alone. Re-normalizing the target also refreshes target_type.
func (d *DB) UpdateWorkspace(id int64, name, target, description, rootPath *string) (*Workspace, error) {
	var targetType *string
	if target != nil {
		normalized, tt := NormalizeWorkspaceTarget(*target)
		target = &normalized
		targetType = &tt
	}
	w, err := scanWorkspace(d.QueryRow(`
UPDATE workspaces SET
	name = CASE WHEN $2::text IS NULL THEN name ELSE NULLIF(trim($2), '') END,
	target = CASE WHEN $3::text IS NULL THEN target ELSE $3 END,
	target_type = CASE WHEN $4::text IS NULL THEN target_type ELSE $4 END,
	description = COALESCE($5, description),
	root_path = CASE WHEN $6::text IS NULL THEN root_path ELSE trim($6) END
WHERE id=$1
RETURNING `+workspaceCols, id, name, target, targetType, description, rootPath))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &w, nil
}

// DeleteWorkspace removes the group; conversations and tasks keep existing and
// fall back to the "未归类" bucket (FK ON DELETE SET NULL).
func (d *DB) DeleteWorkspace(id int64) error {
	_, err := d.Exec(`DELETE FROM workspaces WHERE id=$1`, id)
	return err
}

// ConversationWorkspaceID returns the conversation's workspace (0 when the
// thread is unbound), so derived tasks can inherit the audit target.
func (d *DB) ConversationWorkspaceID(convID int64) (int64, error) {
	var ws sql.NullInt64
	err := d.QueryRow(`SELECT workspace_id FROM conversations WHERE id=$1`, convID).Scan(&ws)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return ws.Int64, nil
}

// SetConversationWorkspace (re)binds a conversation; nil moves it to 未归类.
func (d *DB) SetConversationWorkspace(convID int64, workspaceID *int64) error {
	if _, err := d.Exec(`UPDATE conversations SET workspace_id=$2 WHERE id=$1`, convID, workspaceID); err != nil {
		return err
	}
	if workspaceID != nil {
		_, err := d.Exec(`UPDATE workspaces SET updated_at=now() WHERE id=$1`, *workspaceID)
		return err
	}
	return nil
}

// SetTaskWorkspace binds a task to a workspace (nil clears it).
func (d *DB) SetTaskWorkspace(taskID int64, workspaceID *int64) error {
	if _, err := d.Exec(`UPDATE tasks SET workspace_id=$2 WHERE id=$1`, taskID, workspaceID); err != nil {
		return err
	}
	if workspaceID != nil {
		_, err := d.Exec(`UPDATE workspaces SET updated_at=now() WHERE id=$1`, *workspaceID)
		return err
	}
	return nil
}
