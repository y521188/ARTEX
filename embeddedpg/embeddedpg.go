// Package embeddedpg runs a private PostgreSQL instance for the desktop build.
//
// The desktop edition ships without Docker, so the console needs a database it
// can start itself. The data directory must be an ASCII path: PostgreSQL's
// initdb on Windows mixes the ANSI code page with UTF-8 and aborts when the
// cluster path contains non-ASCII characters (verified on a zh-CN profile).
package embeddedpg

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"time"

	embeddedpostgres "github.com/fergusstrange/embedded-postgres"
)

// Instance is a running private PostgreSQL server.
type Instance struct {
	db  *embeddedpostgres.EmbeddedPostgres
	dsn string
}

// Start initialises (first run) or reuses the cluster under dir and starts it on
// a free loopback port. dir must be an ASCII path.
func Start(dir string) (*Instance, error) {
	if dir == "" {
		return nil, fmt.Errorf("embedded postgres: data directory is empty")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, fmt.Errorf("embedded postgres: resolve %q: %w", dir, err)
	}
	if !isASCII(abs) {
		return nil, fmt.Errorf("embedded postgres: data directory %q must be an ASCII path", abs)
	}
	port, err := freePort()
	if err != nil {
		return nil, fmt.Errorf("embedded postgres: pick port: %w", err)
	}
	// The library wipes RuntimePath on every start, so the binaries must live in
	// a stable, shipped directory. It probes for an extensionless "pg_ctl"; the
	// desktop package seeds that marker next to pg_ctl.exe.
	binDir := filepath.Join(abs, "pgsql")
	if _, statErr := os.Stat(filepath.Join(binDir, "bin", "pg_ctl")); statErr != nil {
		return nil, fmt.Errorf("embedded postgres: binaries not found under %q (ship pgsql/ with the desktop package)", binDir)
	}
	cfg := embeddedpostgres.DefaultConfig().
		Username("artex").
		Password("artex").
		Database("artex").
		Port(uint32(port)).
		BinariesPath(binDir).
		RuntimePath(filepath.Join(abs, "run")).
		DataPath(filepath.Join(abs, "data")).
		CachePath(filepath.Join(abs, "cache")).
		Locale("C").
		Encoding("UTF8").
		StartTimeout(120 * time.Second).
		Logger(os.Stderr)

	db := embeddedpostgres.NewDatabase(cfg)
	if err := db.Start(); err != nil {
		return nil, fmt.Errorf("embedded postgres: start: %w", err)
	}
	return &Instance{
		db:  db,
		dsn: fmt.Sprintf("postgres://artex:artex@127.0.0.1:%d/artex?sslmode=disable", port),
	}, nil
}

// DSN is the loopback connection string for the instance.
func (i *Instance) DSN() string { return i.dsn }

// Stop performs a fast shutdown and waits for the server to exit.
func (i *Instance) Stop() error {
	if i == nil || i.db == nil {
		return nil
	}
	return i.db.Stop()
}

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

func isASCII(s string) bool {
	for _, r := range s {
		if r > 0x7f {
			return false
		}
	}
	return true
}
