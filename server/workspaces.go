package server

import (
	"net/http"
	"strconv"
	"strings"
)

// Workspaces are the sidebar's audit-target groups: "one target = one
// workspace". Conversations and tasks may be bound to one; unbound rows stay in
// the 未归类 bucket. See db/workspaces.go.

const (
	maxWorkspaceNameRunes        = 120
	maxWorkspaceTargetRunes      = 255
	maxWorkspaceDescriptionRunes = 1000
)

func (s *Server) pgListWorkspaces(w http.ResponseWriter, r *http.Request) {
	pg := s.pg(w)
	if pg == nil {
		return
	}
	ws, err := pg.ListWorkspaces()
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"workspaces": ws})
}

func (s *Server) pgCreateWorkspace(w http.ResponseWriter, r *http.Request) {
	pg := s.pg(w)
	if pg == nil {
		return
	}
	var req struct {
		Name        string `json:"name"`
		Target      string `json:"target"`
		Description string `json:"description"`
	}
	if !decodeConversationRequest(w, r, &req) {
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Target = strings.TrimSpace(req.Target)
	req.Description = strings.TrimSpace(req.Description)
	if len([]rune(req.Name)) > maxWorkspaceNameRunes {
		writeErr(w, 400, "name is too long")
		return
	}
	if len([]rune(req.Target)) > maxWorkspaceTargetRunes {
		writeErr(w, 400, "target is too long")
		return
	}
	if len([]rune(req.Description)) > maxWorkspaceDescriptionRunes {
		writeErr(w, 400, "description is too long")
		return
	}
	ws, err := pg.CreateWorkspace(req.Name, req.Target, req.Description)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, ws)
}

func (s *Server) pgUpdateWorkspace(w http.ResponseWriter, r *http.Request) {
	pg := s.pg(w)
	if pg == nil {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, 400, "invalid workspace id")
		return
	}
	var req struct {
		Name        *string `json:"name"`
		Target      *string `json:"target"`
		Description *string `json:"description"`
	}
	if !decodeConversationRequest(w, r, &req) {
		return
	}
	ws, err := pg.UpdateWorkspace(id, req.Name, req.Target, req.Description)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if ws == nil {
		writeErr(w, 404, "workspace not found")
		return
	}
	writeJSON(w, 200, ws)
}

func (s *Server) pgDeleteWorkspace(w http.ResponseWriter, r *http.Request) {
	pg := s.pg(w)
	if pg == nil {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, 400, "invalid workspace id")
		return
	}
	if err := pg.DeleteWorkspace(id); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"deleted": id})
}

// pgSetConversationWorkspace binds (or with null, unbinds) a chat thread.
func (s *Server) pgSetConversationWorkspace(w http.ResponseWriter, r *http.Request) {
	pg := s.pg(w)
	if pg == nil {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, 400, "invalid conversation id")
		return
	}
	var req struct {
		WorkspaceID *int64 `json:"workspace_id"`
	}
	if !decodeConversationRequest(w, r, &req) {
		return
	}
	if req.WorkspaceID != nil {
		ws, err := pg.GetWorkspace(*req.WorkspaceID)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if ws == nil {
			writeErr(w, 400, "workspace not found")
			return
		}
	}
	if err := pg.SetConversationWorkspace(id, req.WorkspaceID); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	c, err := pg.GetConversation(id)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if c == nil {
		writeErr(w, 404, "conversation not found")
		return
	}
	writeJSON(w, 200, c)
}

// validateWorkspaceID makes sure a client-supplied workspace exists; nil is
// always fine (the 未归类 bucket).
func (s *Server) validateWorkspaceID(w http.ResponseWriter, id *int64) bool {
	if id == nil {
		return true
	}
	pg := s.pg(w)
	if pg == nil {
		return false
	}
	ws, err := pg.GetWorkspace(*id)
	if err != nil {
		writeErr(w, 500, err.Error())
		return false
	}
	if ws == nil {
		writeErr(w, 400, "workspace not found")
		return false
	}
	return true
}
