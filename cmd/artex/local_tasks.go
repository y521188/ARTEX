package main

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/Autumn-27/artex/localstore"
)

// registerLocalTaskRoutes exposes manual records and Markdown reports.
func registerLocalTaskRoutes(mux *http.ServeMux, st *localstore.Store) {
	mux.HandleFunc("GET /api/local/tasks", func(w http.ResponseWriter, r *http.Request) {
		tasks, err := st.ListTasks(r.Context(), 100)
		writeLocalTaskResult(w, http.StatusOK, tasks, err)
	})
	mux.HandleFunc("POST /api/local/tasks", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Title  string `json:"title"`
			Target string `json:"target"`
		}
		if !decodeLocalTaskJSON(w, r, 64<<10, &req) || !requireLocalTaskValue(w, req.Title, "title") {
			return
		}
		task, err := st.CreateTask(r.Context(), strings.TrimSpace(req.Title), strings.TrimSpace(req.Target))
		writeLocalTaskResult(w, http.StatusCreated, task, err)
	})
	withTask := func(handler func(http.ResponseWriter, *http.Request, *localstore.Task)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			id, err := parseInt64(r.PathValue("id"))
			if err != nil {
				writeLocalError(w, http.StatusBadRequest, err)
				return
			}
			task, err := st.GetTask(r.Context(), id)
			if err != nil {
				writeLocalTaskResult(w, 0, nil, err)
				return
			}
			handler(w, r, task)
		}
	}
	mux.HandleFunc("GET /api/local/tasks/{id}", withTask(func(w http.ResponseWriter, _ *http.Request, task *localstore.Task) {
		writeLocalJSON(w, http.StatusOK, task)
	}))
	mux.HandleFunc("PATCH /api/local/tasks/{id}", withTask(func(w http.ResponseWriter, r *http.Request, task *localstore.Task) {
		var req struct {
			Status string `json:"status"`
		}
		if decodeLocalTaskJSON(w, r, 64<<10, &req) && requireLocalTaskValue(w, req.Status, "status") {
			err := st.SetTaskStatus(r.Context(), task.ID, strings.TrimSpace(req.Status))
			writeLocalTaskResult(w, http.StatusNoContent, nil, err)
		}
	}))
	mux.HandleFunc("GET /api/local/tasks/{id}/findings", withTask(func(w http.ResponseWriter, r *http.Request, task *localstore.Task) {
		findings, err := st.ListFindings(r.Context(), task.ID)
		writeLocalTaskResult(w, http.StatusOK, findings, err)
	}))
	mux.HandleFunc("POST /api/local/tasks/{id}/findings", withTask(func(w http.ResponseWriter, r *http.Request, task *localstore.Task) {
		var req struct {
			Title    string `json:"title"`
			Severity string `json:"severity"`
			Summary  string `json:"summary"`
		}
		if !decodeLocalTaskJSON(w, r, 64<<10, &req) || !requireLocalTaskValue(w, req.Title, "title") {
			return
		}
		finding, err := st.AddFinding(r.Context(), task.ID, strings.TrimSpace(req.Title), strings.TrimSpace(req.Severity), req.Summary)
		writeLocalTaskResult(w, http.StatusCreated, finding, err)
	}))
	mux.HandleFunc("GET /api/local/tasks/{id}/report", withTask(func(w http.ResponseWriter, r *http.Request, task *localstore.Task) {
		report, err := st.OpenReport(task.ID)
		if err != nil {
			writeLocalTaskResult(w, 0, nil, err)
			return
		}
		defer report.Close()
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		http.ServeContent(w, r, "report.md", time.Time{}, report)
	}))
	mux.HandleFunc("PUT /api/local/tasks/{id}/report", withTask(func(w http.ResponseWriter, r *http.Request, task *localstore.Task) {
		var req struct {
			Markdown *string `json:"markdown"`
		}
		if !decodeLocalTaskJSON(w, r, 8<<20, &req) {
			return
		}
		if req.Markdown == nil {
			writeLocalError(w, http.StatusBadRequest, errors.New("markdown is required"))
			return
		}
		_, err := st.WriteReport(task.ID, *req.Markdown)
		writeLocalTaskResult(w, http.StatusNoContent, nil, err)
	}))
}

func decodeLocalTaskJSON(w http.ResponseWriter, r *http.Request, limit int64, value any) bool {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeLocalError(w, http.StatusUnsupportedMediaType, errors.New("expected application/json"))
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	err = dec.Decode(value)
	if err == nil {
		err = dec.Decode(new(json.RawMessage))
		if errors.Is(err, io.EOF) {
			return true
		}
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		writeLocalError(w, http.StatusRequestEntityTooLarge, tooLarge)
	} else {
		writeLocalError(w, http.StatusBadRequest, errors.New("invalid JSON request"))
	}
	return false
}

func requireLocalTaskValue(w http.ResponseWriter, value, field string) bool {
	if strings.TrimSpace(value) != "" {
		return true
	}
	writeLocalError(w, http.StatusBadRequest, errors.New(field+" is required"))
	return false
}

func writeLocalTaskResult(w http.ResponseWriter, code int, value any, err error) {
	switch {
	case errors.Is(err, localstore.ErrNotFound), errors.Is(err, os.ErrNotExist):
		writeLocalError(w, http.StatusNotFound, localstore.ErrNotFound)
	case err != nil:
		writeLocalError(w, http.StatusInternalServerError, err)
	case code == http.StatusNoContent:
		w.WriteHeader(code)
	default:
		writeLocalJSON(w, code, value)
	}
}
