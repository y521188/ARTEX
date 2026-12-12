package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/Autumn-27/artex/localstore"
	"github.com/Autumn-27/artex/server"
)

// defaultLocalRoot is where -local keeps its database and workspace when the
// operator did not pass -data. It is a per-user directory, not the executable's
// folder: an installed exe under Program Files cannot write next to itself.
func defaultLocalRoot() string {
	if runtime.GOOS == "windows" {
		if dir := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(dir) {
			root := filepath.Join(dir, "ARTEX")
			if _, err := os.Stat(filepath.Join(root, "artex.db")); errors.Is(err, os.ErrNotExist) {
				if legacy, err := os.UserConfigDir(); err == nil {
					legacy = filepath.Join(legacy, "ARTEX")
					if _, err := os.Stat(filepath.Join(legacy, "artex.db")); err == nil {
						return legacy
					}
				}
			}
			return root
		}
	}
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "ARTEX")
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".artex")
	}
	return "artex-local"
}

// currentOSUser is the account the local agent runs as. It is also the identity
// shown in the UI: the local build has no login of its own.
func currentOSUser() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	if v := strings.TrimSpace(os.Getenv("USERNAME")); v != "" {
		return v
	}
	if v := strings.TrimSpace(os.Getenv("USER")); v != "" {
		return v
	}
	return "ARTEX"
}

// localHostAllowed rejects requests whose Host header is not a loopback name.
// The listener is already bound to 127.0.0.1, but a browser can be pointed at a
// DNS name that resolves there (DNS rebinding); checking Host closes that hole.
func localHostAllowed(hostport string) bool {
	if hostport == "" {
		return false
	}
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip, err := netip.ParseAddr(host)
	return err == nil && ip.IsLoopback()
}

// runLocal starts the single-user local agent: SQLite + a workspace directory,
// no PostgreSQL, no Docker, no password. It blocks until the process is asked
// to stop.
func runLocal(root, addr string) int {
	host, port, err := net.SplitHostPort(addr)
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	ip, ipErr := netip.ParseAddr(host)
	if err != nil || ipErr != nil || !ip.IsLoopback() {
		slog.Error("[local] listen address must be loopback", "addr", addr)
		return 1
	}
	st, err := localstore.Open(root)
	if err != nil {
		slog.Error("[local] open store", "err", err)
		return 1
	}
	defer st.Close()

	ln, err := net.Listen("tcp", net.JoinHostPort(host, port))
	if err != nil {
		slog.Error("[local] listen", "addr", addr, "err", err)
		return 1
	}
	url := "http://" + ln.Addr().String()
	page := url + "/local/"
	fmt.Print(banner)
	fmt.Println("  ARTEX local agent 路 single-user mode")
	fmt.Printf("  version %s  路  %s/%s  路  listening on %s\n", version, runtime.GOOS, runtime.GOARCH, ln.Addr())
	fmt.Printf("  user: %s\n  data: %s\n  open: %s\n\n", currentOSUser(), st.Root(), page)

	srv := &http.Server{
		Handler:           localHandler(st),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("[local] serve", "err", err)
		}
	}()
	if os.Getenv("ARTEX_NO_BROWSER") == "" {
		go func() {
			time.Sleep(300 * time.Millisecond)
			openLocalBrowser(page)
		}()
	}

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt)
	defer signal.Stop(sig)
	<-sig

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
	return 0
}

func openLocalBrowser(target string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", target)
	case "darwin":
		cmd = exec.Command("open", target)
	default:
		cmd = exec.Command("xdg-open", target)
	}
	if err := cmd.Start(); err != nil {
		slog.Warn("[local] could not open a browser", "err", err)
	}
}

type localStatus struct {
	localstore.Status
	Local   bool   `json:"local"`
	User    string `json:"user"`
	Version string `json:"version"`
}

type localModel struct {
	Provider   string `json:"provider"`
	Model      string `json:"model"`
	BaseURL    string `json:"base_url,omitempty"`
	Configured bool   `json:"configured"`
}

type saveModelRequest struct {
	Provider string `json:"provider"`
	APIKey   string `json:"api_key"`
	Model    string `json:"model"`
	BaseURL  string `json:"base_url"`
}

func defaultModel(provider string) string {
	switch provider {
	case "openai":
		return "gpt-4.1"
	case "anthropic":
		return "claude-sonnet-4-5"
	case "deepseek":
		return "deepseek-chat"
	default:
		return ""
	}
}

func validProvider(p string) bool {
	switch p {
	case "openai", "anthropic", "deepseek", "compatible":
		return true
	}
	return false
}

// localHandler serves the onboarding page and its small JSON API.
func localHandler(st *localstore.Store) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/local/health", func(w http.ResponseWriter, _ *http.Request) {
		writeLocalJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /api/local/chat", localChatHandler(st))
	mux.HandleFunc("GET /api/local/conversations", localConversationsHandler(st))
	mux.HandleFunc("GET /api/local/conversations/{id}/messages", localMessagesHandler(st))
	registerLocalTaskRoutes(mux, st)
	newLocalWorkspacesAPI(st).register(mux)
	mux.HandleFunc("GET /api/local/status", func(w http.ResponseWriter, r *http.Request) {
		s, err := st.Status(r.Context())
		if err != nil {
			writeLocalError(w, http.StatusInternalServerError, err)
			return
		}
		writeLocalJSON(w, http.StatusOK, localStatus{Status: s, Local: true, User: currentOSUser(), Version: version})
	})
	mux.HandleFunc("GET /api/local/settings", func(w http.ResponseWriter, r *http.Request) {
		m, err := readLocalModel(r.Context(), st)
		if err != nil {
			writeLocalError(w, http.StatusInternalServerError, err)
			return
		}
		writeLocalJSON(w, http.StatusOK, m)
	})
	mux.HandleFunc("PUT /api/local/settings", func(w http.ResponseWriter, r *http.Request) {
		body := http.MaxBytesReader(w, r.Body, 64<<10)
		dec := json.NewDecoder(body)
		dec.DisallowUnknownFields()
		var req saveModelRequest
		if err := dec.Decode(&req); err != nil {
			writeLocalError(w, http.StatusBadRequest, fmt.Errorf("invalid request body: %w", err))
			return
		}
		req.Provider = strings.ToLower(strings.TrimSpace(req.Provider))
		if !validProvider(req.Provider) {
			writeLocalError(w, http.StatusBadRequest, errors.New("unsupported provider"))
			return
		}
		req.Model = strings.TrimSpace(req.Model)
		if req.Model == "" {
			req.Model = defaultModel(req.Provider)
		}
		req.BaseURL = strings.TrimSpace(req.BaseURL)
		if req.Provider == "compatible" {
			if req.BaseURL == "" {
				writeLocalError(w, http.StatusBadRequest, errors.New("base_url is required for a compatible provider"))
				return
			}
			u, err := url.Parse(req.BaseURL)
			if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
				writeLocalError(w, http.StatusBadRequest, errors.New("base_url must be an http(s) URL"))
				return
			}
		} else {
			req.BaseURL = ""
		}
		req.APIKey = strings.TrimSpace(req.APIKey)
		if req.APIKey == "" {
			if _, ok, err := st.GetSecret(r.Context(), "llm.api_key"); err != nil {
				writeLocalError(w, http.StatusInternalServerError, err)
				return
			} else if !ok {
				writeLocalError(w, http.StatusBadRequest, errors.New("api_key is required"))
				return
			}
		} else if len(req.APIKey) < 8 {
			writeLocalError(w, http.StatusBadRequest, errors.New("api_key looks too short"))
			return
		}
		err := st.SaveModelConfig(r.Context(), localstore.ModelConfig{
			Provider: req.Provider, Model: req.Model, BaseURL: req.BaseURL, APIKey: req.APIKey,
		})
		if err != nil {
			writeLocalError(w, http.StatusInternalServerError, err)
			return
		}
		m, err := readLocalModel(r.Context(), st)
		if err != nil {
			writeLocalError(w, http.StatusInternalServerError, err)
			return
		}
		writeLocalJSON(w, http.StatusOK, m)
	})
	ui := server.WebUIHandler()
	mux.Handle("GET /local/", ui)
	mux.Handle("GET /_next/", ui)
	mux.HandleFunc("GET /favicon.ico", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		http.Redirect(w, r, "/local/", http.StatusFound)
	})

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !localHostAllowed(r.Host) {
			writeLocalError(w, http.StatusForbidden, errors.New("local agent only accepts requests addressed to this machine"))
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		mux.ServeHTTP(w, r)
	})
}

func readLocalModel(ctx context.Context, st *localstore.Store) (localModel, error) {
	cfg, err := st.LoadModelConfig(ctx)
	if err != nil {
		return localModel{}, err
	}
	return localModel{
		Provider: cfg.Provider, Model: cfg.Model, BaseURL: cfg.BaseURL,
		Configured: cfg.Provider != "" && cfg.APIKey != "",
	}, nil
}

func writeLocalJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeLocalError(w http.ResponseWriter, code int, err error) {
	writeLocalJSON(w, code, map[string]string{"error": err.Error()})
}
