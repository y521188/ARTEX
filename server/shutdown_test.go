package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestShutdownRouteRejectedWithoutToken(t *testing.T) {
	s := &Server{}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/shutdown", nil)
	req.RemoteAddr = "127.0.0.1:9"
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 when shutdown is not configured", rec.Code)
	}
}

func TestShutdownRequiresLoopbackAndToken(t *testing.T) {
	called := make(chan struct{})
	s := &Server{
		shutdownToken: "desktop-token",
		shutdownFn: func() {
			select {
			case <-called:
			default:
				close(called)
			}
		},
	}
	h := s.Handler()

	denied := func(remote, token string) {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/shutdown", nil)
		req.RemoteAddr = remote
		if token != "" {
			req.Header.Set(shutdownHeader, token)
		}
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("remote %s token %q: status = %d, want 403", remote, token, rec.Code)
		}
	}
	denied("127.0.0.1:9", "")
	denied("127.0.0.1:9", "nope")
	denied("10.1.2.3:9", "desktop-token")

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/shutdown", nil)
	req.RemoteAddr = "127.0.0.1:9"
	req.Header.Set(shutdownHeader, "desktop-token")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, want 202; body=%s", rec.Code, rec.Body.String())
	}
	select {
	case <-called:
	case <-time.After(time.Second):
		t.Fatal("shutdown callback was not called")
	}

	// A second request must not call the callback again.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/shutdown", nil)
	req.RemoteAddr = "[::1]:9"
	req.Header.Set(shutdownHeader, "desktop-token")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("second status = %d, want 202", rec.Code)
	}
}
