package server

import (
	"crypto/subtle"
	"net/http"
	"strings"
)

// shutdownHeader carries the desktop shell's one-time process token.
// A custom header makes the request non-simple, so a web page on another
// origin cannot trigger it: the CORS allow-list does not include this name.
const shutdownHeader = "X-ARTEX-Shutdown"

// WithShutdown enables POST /api/shutdown for the desktop shell. The token is
// the value of ARTEX_SHUTDOWN_TOKEN, which main removes from the environment
// before any child process is spawned. An empty token leaves the route off,
// so a normal server deployment does not grow a shutdown endpoint.
func WithShutdown(token string, fn func()) Option {
	return func(s *Server) {
		token = strings.TrimSpace(token)
		if token == "" || fn == nil {
			return
		}
		s.shutdownToken = token
		s.shutdownFn = fn
	}
}

// shutdownDesktop asks the process to exit the same way a stop signal does.
// The handler returns before the callback runs: the callback cancels the
// server context, and Shutdown waits for this request to finish.
func (s *Server) shutdownDesktop(w http.ResponseWriter, r *http.Request) {
	if s == nil || s.shutdownFn == nil || s.shutdownToken == "" {
		writeErr(w, http.StatusNotFound, "Not found")
		return
	}
	if !isLoopbackHost(peerIP(r)) {
		writeErr(w, http.StatusForbidden, "Shutdown is only available from this computer")
		return
	}
	got := r.Header.Get(shutdownHeader)
	if subtle.ConstantTimeCompare([]byte(got), []byte(s.shutdownToken)) != 1 {
		writeErr(w, http.StatusForbidden, "Shutdown token rejected")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]bool{"shutting_down": true})
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	fn := s.shutdownFn
	go s.shutdownOnce.Do(func() { fn() })
}
