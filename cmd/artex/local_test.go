package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/Autumn-27/artex/localstore"
)

func newLocalHandler(t *testing.T) http.Handler {
	t.Helper()
	st, err := localstore.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return localHandler(st)
}

func localRequest(h http.Handler, method, path, body, host string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if host != "" {
		req.Host = host
	}
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func TestLocalStatusEndpoint(t *testing.T) {
	h := newLocalHandler(t)
	rr := localRequest(h, http.MethodGet, "/api/local/status", "", "127.0.0.1:8790")
	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rr.Code, rr.Body.String())
	}
	var st localStatus
	if err := json.Unmarshal(rr.Body.Bytes(), &st); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !st.Local || st.User == "" || st.Version == "" {
		t.Fatalf("unexpected status: %+v", st)
	}
	if st.ModelConfigured {
		t.Fatal("fresh store reports a configured model")
	}
}

func TestLocalRejectsNonLoopbackHost(t *testing.T) {
	h := newLocalHandler(t)
	rr := localRequest(h, http.MethodGet, "/api/local/status", "", "evil.example:8790")
	if rr.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rr.Code)
	}
}

func TestLocalSaveSettings(t *testing.T) {
	h := newLocalHandler(t)

	rr := localRequest(h, http.MethodPut, "/api/local/settings",
		`{"provider":"deepseek","api_key":"sk-test-123456","model":"","base_url":""}`, "localhost:8790")
	if rr.Code != http.StatusOK {
		t.Fatalf("save = %d body=%s", rr.Code, rr.Body.String())
	}
	var m localModel
	if err := json.Unmarshal(rr.Body.Bytes(), &m); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !m.Configured || m.Provider != "deepseek" || m.Model != "deepseek-chat" {
		t.Fatalf("unexpected settings: %+v", m)
	}

	// A second save without a key keeps the stored key.
	rr = localRequest(h, http.MethodPut, "/api/local/settings",
		`{"provider":"deepseek","api_key":"","model":"deepseek-reasoner"}`, "localhost:8790")
	if rr.Code != http.StatusOK {
		t.Fatalf("second save = %d body=%s", rr.Code, rr.Body.String())
	}
	rr = localRequest(h, http.MethodGet, "/api/local/status", "", "localhost:8790")
	var st localStatus
	if err := json.Unmarshal(rr.Body.Bytes(), &st); err != nil {
		t.Fatalf("decode status: %v", err)
	}
	if !st.ModelConfigured || st.Model != "deepseek-reasoner" {
		t.Fatalf("status after save: %+v", st)
	}
}

func TestLocalSaveSettingsValidation(t *testing.T) {
	h := newLocalHandler(t)
	cases := []string{
		`{"provider":"nope","api_key":"sk-test-123456"}`,
		`{"provider":"openai","api_key":"short"}`,
		`{"provider":"compatible","api_key":"sk-test-123456"}`,
		`{"provider":"compatible","api_key":"sk-test-123456","base_url":"ftp://example.com"}`,
	}
	for _, body := range cases {
		rr := localRequest(h, http.MethodPut, "/api/local/settings", body, "localhost:8790")
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("%s: status = %d, want 400 (%s)", body, rr.Code, rr.Body.String())
		}
	}
}

func TestLocalRedirectsToUI(t *testing.T) {
	h := newLocalHandler(t)
	rr := localRequest(h, http.MethodGet, "/", "", "127.0.0.1:8790")
	if rr.Code != http.StatusFound {
		t.Fatalf("status = %d", rr.Code)
	}
	if got := rr.Header().Get("Location"); got != "/local/" {
		t.Fatalf("location = %q", got)
	}
}

func TestLocalWindowsDataDirectory(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows data directory")
	}
	local := filepath.Join(t.TempDir(), "Local")
	roaming := filepath.Join(t.TempDir(), "Roaming")
	t.Setenv("LOCALAPPDATA", local)
	t.Setenv("APPDATA", roaming)
	want := filepath.Join(local, "ARTEX")
	if got := defaultLocalRoot(); got != want {
		t.Fatalf("new data directory = %q, want %q", got, want)
	}
	legacy := filepath.Join(roaming, "ARTEX")
	if err := os.MkdirAll(legacy, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "artex.db"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := defaultLocalRoot(); got != legacy {
		t.Fatalf("existing data directory = %q, want %q", got, legacy)
	}
}

func TestLocalTaskRecordsAndReportSurviveRestart(t *testing.T) {
	root := t.TempDir()
	st, err := localstore.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	h := localHandler(st)
	request := func(method, path, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		res := localRequest(h, method, path, body, "localhost:8790")
		if res.Code != want {
			t.Fatalf("%s %s = %d, want %d (%s)", method, path, res.Code, want, res.Body.String())
		}
		return res
	}
	const tasks = "/api/local/tasks"
	const task = tasks + "/1"
	request("POST", tasks, `{"title":"Review"} {}`, http.StatusBadRequest)
	request("POST", tasks, `{"title":"Review"}`, http.StatusCreated)
	request("PATCH", task, `{"status":"done"}`, http.StatusNoContent)
	request("POST", task+"/findings", `{"title":"Missing inventory entry"}`, http.StatusCreated)
	request("GET", task+"/report", "", http.StatusNotFound)
	request("PUT", tasks+"/99/report", `{"markdown":"# Missing"}`, http.StatusNotFound)
	request("PUT", task+"/report", `{"markdown":"# Review"}`, http.StatusNoContent)
	reportPath := filepath.Join(st.TaskDir(1), "report.md")
	if body, err := os.ReadFile(reportPath); err != nil || string(body) != "# Review" {
		t.Fatalf("report file = %q, %v", body, err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := localstore.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	h = localHandler(reopened)
	var rows []localstore.Task
	res := request("GET", tasks, "", http.StatusOK)
	if err := json.Unmarshal(res.Body.Bytes(), &rows); err != nil || len(rows) != 1 || rows[0].Status != "done" {
		t.Fatalf("tasks after reopen = %v, %v", rows, err)
	}
	res = request("GET", task+"/findings", "", http.StatusOK)
	var findings []localstore.Finding
	if err := json.Unmarshal(res.Body.Bytes(), &findings); err != nil || len(findings) != 1 || findings[0].Severity != "info" {
		t.Fatalf("findings after reopen = %v, %v", findings, err)
	}
	res = request("GET", task+"/report", "", http.StatusOK)
	if res.Body.String() != "# Review" || res.Header().Get("Content-Type") != "text/plain; charset=utf-8" {
		t.Fatalf("unexpected report response: %q, %v", res.Body.String(), res.Header())
	}
}
