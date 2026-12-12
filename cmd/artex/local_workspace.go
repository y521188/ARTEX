package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Autumn-27/artex/agent"
	"github.com/Autumn-27/artex/db"
	"github.com/Autumn-27/artex/localstore"
	"github.com/Autumn-27/norma/llm"
	"github.com/Autumn-27/norma/transcript"
)

// workspaceKinds are the audit targets a workspace can record. "domain" covers
// a website, "app" an installed desktop/mobile application, "repo" an
// open-source checkout; "other" leaves room for anything else.
var workspaceKinds = map[string]bool{"": true, "domain": true, "app": true, "repo": true, "other": true}

type localWorkspacesAPI struct {
	st   *localstore.Store
	mu   sync.Mutex
	busy map[int64]bool
}

func newLocalWorkspacesAPI(st *localstore.Store) *localWorkspacesAPI {
	return &localWorkspacesAPI{st: st, busy: map[int64]bool{}}
}

func (a *localWorkspacesAPI) register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/local/workspaces", a.list)
	mux.HandleFunc("POST /api/local/workspaces", a.create)
	mux.HandleFunc("GET /api/local/workspaces/{id}", a.get)
	mux.HandleFunc("PATCH /api/local/workspaces/{id}", a.update)
	mux.HandleFunc("DELETE /api/local/workspaces/{id}", a.remove)
	mux.HandleFunc("POST /api/local/workspaces/{id}/chat", a.chat)
}

func (a *localWorkspacesAPI) list(w http.ResponseWriter, r *http.Request) {
	list, err := a.st.ListWorkspaces(r.Context())
	if err != nil {
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	writeLocalJSON(w, http.StatusOK, list)
}

type createWorkspaceRequest struct {
	Name       string `json:"name"`
	RootPath   string `json:"root_path"`
	TargetKind string `json:"target_kind"`
	Target     string `json:"target"`
}

func (a *localWorkspacesAPI) create(w http.ResponseWriter, r *http.Request) {
	var req createWorkspaceRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeLocalError(w, http.StatusBadRequest, fmt.Errorf("invalid request body: %w", err))
		return
	}
	req.TargetKind = strings.ToLower(strings.TrimSpace(req.TargetKind))
	if !workspaceKinds[req.TargetKind] {
		writeLocalError(w, http.StatusBadRequest, errors.New("unsupported target kind"))
		return
	}
	ws, _, err := a.st.CreateWorkspace(r.Context(), req.Name, req.RootPath, req.TargetKind, req.Target)
	if errors.Is(err, localstore.ErrConflict) {
		writeLocalError(w, http.StatusConflict, errors.New("this folder is already a workspace"))
		return
	}
	if err != nil {
		writeLocalError(w, http.StatusBadRequest, err)
		return
	}
	writeLocalJSON(w, http.StatusCreated, ws)
}

func (a *localWorkspacesAPI) get(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64(r.PathValue("id"))
	if err != nil {
		writeLocalError(w, http.StatusBadRequest, errors.New("invalid workspace id"))
		return
	}
	ws, err := a.st.GetWorkspace(r.Context(), id)
	if errors.Is(err, localstore.ErrNotFound) {
		writeLocalError(w, http.StatusNotFound, err)
		return
	}
	if err != nil {
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	writeLocalJSON(w, http.StatusOK, ws)
}

func (a *localWorkspacesAPI) update(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64(r.PathValue("id"))
	if err != nil {
		writeLocalError(w, http.StatusBadRequest, errors.New("invalid workspace id"))
		return
	}
	var req createWorkspaceRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeLocalError(w, http.StatusBadRequest, fmt.Errorf("invalid request body: %w", err))
		return
	}
	req.TargetKind = strings.ToLower(strings.TrimSpace(req.TargetKind))
	if !workspaceKinds[req.TargetKind] {
		writeLocalError(w, http.StatusBadRequest, errors.New("unsupported target kind"))
		return
	}
	ws, err := a.st.UpdateWorkspace(r.Context(), id, req.Name, req.TargetKind, req.Target)
	if errors.Is(err, localstore.ErrNotFound) {
		writeLocalError(w, http.StatusNotFound, err)
		return
	}
	if err != nil {
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	writeLocalJSON(w, http.StatusOK, ws)
}

func (a *localWorkspacesAPI) remove(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64(r.PathValue("id"))
	if err != nil {
		writeLocalError(w, http.StatusBadRequest, errors.New("invalid workspace id"))
		return
	}
	if err := a.st.DeleteWorkspace(r.Context(), id); err != nil {
		if errors.Is(err, localstore.ErrNotFound) {
			writeLocalError(w, http.StatusNotFound, err)
			return
		}
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// acquire marks the supervisor busy. The same lock keeps two browser tabs from
// driving the same folder at once (they would overwrite each other's files).
func (a *localWorkspacesAPI) acquire(id int64) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.busy[id] {
		return false
	}
	a.busy[id] = true
	return true
}

func (a *localWorkspacesAPI) release(id int64) {
	a.mu.Lock()
	delete(a.busy, id)
	a.mu.Unlock()
}

type workspaceChatRequest struct {
	Message string `json:"message"`
}

// activityEvent is the JSON shape streamed to the UI for each agent step.
type activityEvent struct {
	Kind      string    `json:"kind,omitempty"`
	Worker    string    `json:"worker,omitempty"`
	Tool      string    `json:"tool,omitempty"`
	Summary   string    `json:"summary,omitempty"`
	Detail    string    `json:"detail,omitempty"`
	IsError   bool      `json:"is_error,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// chat streams one supervisor turn. The supervisor is the only conversation a
// workspace exposes; tool calls and internal steps are streamed as activities
// instead of becoming separate conversations.
func (a *localWorkspacesAPI) chat(w http.ResponseWriter, r *http.Request) {
	id, err := parseInt64(r.PathValue("id"))
	if err != nil {
		writeLocalError(w, http.StatusBadRequest, errors.New("invalid workspace id"))
		return
	}
	ws, err := a.st.GetWorkspace(r.Context(), id)
	if errors.Is(err, localstore.ErrNotFound) {
		writeLocalError(w, http.StatusNotFound, err)
		return
	}
	if err != nil {
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	sup, err := a.st.EnsureSupervisor(r.Context(), ws.ID)
	if err != nil {
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	var req workspaceChatRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeLocalError(w, http.StatusBadRequest, fmt.Errorf("invalid request body: %w", err))
		return
	}
	req.Message = strings.TrimSpace(req.Message)
	if req.Message == "" {
		writeLocalError(w, http.StatusBadRequest, errors.New("message is empty"))
		return
	}

	cfg, err := loadLocalChatConfig(r.Context(), a.st)
	if err != nil {
		writeLocalError(w, http.StatusBadRequest, err)
		return
	}
	prov, err := localProvider(cfg)
	if err != nil {
		writeLocalError(w, http.StatusBadRequest, err)
		return
	}
	if !a.acquire(sup.ID) {
		writeLocalError(w, http.StatusConflict, errors.New("this workspace is already running a turn"))
		return
	}
	defer a.release(sup.ID)

	if _, err := a.st.AppendMessage(r.Context(), sup.ID, "user", req.Message); err != nil {
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	history, err := a.st.ListMessages(r.Context(), sup.ID, 50)
	if err != nil {
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	modelMessage := req.Message
	if len(history) <= 1 {
		modelMessage = workspacePreamble(ws) + req.Message
	}

	transcriptDir := filepath.Join(a.st.Root(), "transcripts")
	if err := os.MkdirAll(transcriptDir, 0o755); err != nil {
		writeLocalError(w, http.StatusInternalServerError, err)
		return
	}
	chatAgent := agent.NewChatAgent(prov, cfg.Model, ws.RootPath, transcript.NewStore(transcriptDir), 200_000)

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeLocalError(w, http.StatusInternalServerError, errors.New("streaming unsupported"))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	stream := &localSSE{w: w, flusher: flusher}
	if err := stream.send("start", map[string]any{
		"workspace_id":    ws.ID,
		"conversation_id": sup.ID,
		"provider":        cfg.Provider,
		"model":           cfg.Model,
	}); err != nil {
		return
	}

	sessionID := fmt.Sprintf("conv-%d", sup.ID)
	answer, chatErr := chatAgent.Chat(r.Context(), "supervisor", sessionID, modelMessage, 60, 30*time.Minute, false,
		func(act db.Activity) {
			_ = stream.send("activity", activityEvent{
				Kind: act.Kind, Worker: act.Worker, Tool: act.Tool, Summary: act.Summary,
				Detail: truncateRunes(act.Detail, 16_000), IsError: act.IsError, CreatedAt: act.CreatedAt,
			})
		})
	if chatErr != nil {
		slog.Warn("[local] supervisor turn failed", "workspace", ws.ID, "err", chatErr)
		_ = stream.send("error", map[string]string{"error": chatErr.Error()})
		return
	}
	// Persist with a fresh context: the request context may be canceled already
	// if the browser navigated away after the answer was produced.
	saveCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	msg, err := a.st.AppendMessage(saveCtx, sup.ID, "assistant", answer)
	if err != nil {
		_ = stream.send("error", map[string]string{"error": "could not save the reply: " + err.Error()})
		return
	}
	_ = stream.send("done", map[string]any{
		"workspace_id":    ws.ID,
		"conversation_id": sup.ID,
		"message_id":      msg.ID,
		"content":         answer,
	})
}

// workspacePreamble tells the supervisor which folder it owns and which target
// the operator is auditing. It is prepended to the first message only; the
// transcript carries it for later turns.
func workspacePreamble(ws *localstore.Workspace) string {
	var b strings.Builder
	b.WriteString("[当前工作区]\n")
	fmt.Fprintf(&b, "名称：%s\n文件夹：%s\n", ws.Name, ws.RootPath)
	if ws.TargetKind != "" || ws.Target != "" {
		fmt.Fprintf(&b, "审查目标：%s（类型：%s）\n", ws.Target, ws.TargetKind)
	} else {
		b.WriteString("审查目标：尚未设置\n")
	}
	b.WriteString("所有文件操作请以该文件夹为工作目录；除非用户明确要求，不要修改工作区以外的文件。\n\n")
	return b.String()
}

// localProvider maps the local settings to an agent provider config. DeepSeek
// and "compatible" are OpenAI-compatible APIs, so they reuse the openai format
// with their own base URL.
func localProvider(cfg localChatConfig) (llm.Provider, error) {
	conf := agent.ConfigFrom("openai", cfg.Model, cfg.BaseURL, cfg.APIKey, "")
	switch cfg.Provider {
	case "deepseek":
		conf = agent.ConfigFrom("openai", cfg.Model, "https://api.deepseek.com", cfg.APIKey, "")
	case "compatible":
		conf = agent.ConfigFrom("openai", cfg.Model, cfg.BaseURL, cfg.APIKey, "")
	case "openai":
		conf = agent.ConfigFrom("openai", cfg.Model, "", cfg.APIKey, "")
	case "anthropic":
		conf = agent.ConfigFrom("anthropic", cfg.Model, "", cfg.APIKey, "")
	default:
		return nil, fmt.Errorf("unknown provider %q", cfg.Provider)
	}
	return conf.NewProvider()
}

// localSSE serialises writes: the agent emits activities from tool goroutines,
// and concurrent writes to one ResponseWriter would interleave frames.
type localSSE struct {
	w       http.ResponseWriter
	flusher http.Flusher
	mu      sync.Mutex
	broken  bool
}

func (s *localSSE) send(event string, payload any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken {
		return errors.New("stream closed")
	}
	if err := writeLocalEvent(s.w, s.flusher, event, payload); err != nil {
		s.broken = true
		return err
	}
	return nil
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "\n…[truncated]"
}
