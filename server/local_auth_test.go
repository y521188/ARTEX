package server

import (
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/golang-jwt/jwt/v5"
)

func TestIsLoopbackListen(t *testing.T) {
	cases := map[string]bool{
		"127.0.0.1:8787":   true,
		"localhost:8787":   true,
		"[::1]:8787":       true,
		":8787":            false,
		"0.0.0.0:8787":     false,
		"192.168.1.5:8787": false,
		"not-an-address":   false,
	}
	for addr, want := range cases {
		if got := IsLoopbackListen(addr); got != want {
			t.Errorf("IsLoopbackListen(%q)=%v want %v", addr, got, want)
		}
	}
}

func TestAuthLocalIssuesOSSUserSession(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	s := &Server{localAuth: true, jwtKey: key}
	req := httptest.NewRequest("POST", "/api/auth/local", nil)
	req.Host = "127.0.0.1:8787"
	rec := httptest.NewRecorder()
	s.authLocal(rec, req)

	if rec.Code != 200 {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Token string `json:"token"`
		User  string `json:"user"`
		Local bool   `json:"local"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.Local || resp.User == "" || resp.User != localOSUser() {
		t.Fatalf("resp=%+v want local session for %q", resp, localOSUser())
	}
	if !verifyJWT(resp.Token, key, 0) {
		t.Fatal("issued token does not verify")
	}
	if sub := jwtSubject(resp.Token, key); sub != resp.User {
		t.Fatalf("subject=%q want %q", sub, resp.User)
	}
	claims := &sessionClaims{}
	if _, err := jwt.ParseWithClaims(resp.Token, claims, func(*jwt.Token) (any, error) { return key, nil }); err != nil {
		t.Fatal(err)
	}
	if !claims.Local {
		t.Fatal("local token is missing the local claim")
	}
}

func TestAuthLocalRejectsDisabledAndNonLoopbackHosts(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	for _, tc := range []struct {
		name     string
		local    bool
		host     string
		wantCode int
	}{
		{"disabled", false, "127.0.0.1:8787", 404},
		{"lan address", true, "192.168.1.5:8787", 403},
		{"rebound name", true, "evil.example:8787", 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &Server{localAuth: tc.local, jwtKey: key}
			req := httptest.NewRequest("POST", "/api/auth/local", nil)
			req.Host = tc.host
			rec := httptest.NewRecorder()
			s.authLocal(rec, req)
			if rec.Code != tc.wantCode {
				t.Fatalf("status=%d want %d body=%s", rec.Code, tc.wantCode, rec.Body.String())
			}
		})
	}
}

func TestLocalOSUserPrefersConfiguredName(t *testing.T) {
	t.Setenv("ARTEX_OS_USER", "  desktop-user  ")
	if got := localOSUser(); got != "desktop-user" {
		t.Fatalf("localOSUser()=%q want desktop-user", got)
	}
}

func TestAuthStatusLocalDoesNotTouchDatabase(t *testing.T) {
	s := &Server{localAuth: true}
	rec := httptest.NewRecorder()
	s.authStatus(rec, httptest.NewRequest("GET", "/api/auth/status", nil))

	if rec.Code != 200 {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Initialized bool   `json:"initialized"`
		Local       bool   `json:"local"`
		User        string `json:"user"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.Initialized || !resp.Local || resp.User != localOSUser() {
		t.Fatalf("resp=%+v want an initialised local instance for %q", resp, localOSUser())
	}
}

func TestInitSetupTokenSkipsLocal(t *testing.T) {
	s := &Server{localAuth: true}
	s.initSetupToken()
	if s.setupToken != "" {
		t.Fatalf("setup token=%q want empty on a local instance", s.setupToken)
	}
}
