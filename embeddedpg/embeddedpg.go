// Package embeddedpg runs a private PostgreSQL instance for the desktop build.
//
// The desktop edition ships without Docker, so the console needs a database it
// can start itself. The data directory must be an ASCII path: PostgreSQL's
// initdb on Windows mixes the ANSI code page with UTF-8 and aborts when the
// cluster path contains non-ASCII characters (verified on a zh-CN profile).
//
// The listen port is remembered in a file next to the data directory. A later
// start connects to that server when it is already up, instead of launching a
// second postmaster against the same data directory. Stop asks pg_ctl for a
// fast shutdown so the next cold start does not have to replay a crash.
package embeddedpg

import (
	"context"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	embeddedpostgres "github.com/fergusstrange/embedded-postgres"
	"github.com/jackc/pgx/v5"
)

// defaultPort is used when this machine has not started the cluster before.
// A busy port falls back to any free loopback port, which is then remembered.
const defaultPort = 54329

// Instance is a running private PostgreSQL server.
type Instance struct {
	dsn      string
	binDir   string
	dataPath string
}

// Start initialises (first run) or reuses the cluster under dir. dir must be
// an ASCII path. An already running cluster is reused; otherwise it is started
// on the port saved beside dir.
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
	// The library wipes RuntimePath on every start, so the binaries must live in
	// a stable, shipped directory. It probes for an extensionless "pg_ctl"; the
	// desktop package seeds that marker next to pg_ctl.exe.
	if err := seedFromPackage(abs); err != nil {
		return nil, fmt.Errorf("embedded postgres: %w", err)
	}
	binDir := filepath.Join(abs, "pgsql")
	if _, statErr := os.Stat(filepath.Join(binDir, "bin", "pg_ctl")); statErr != nil {
		return nil, fmt.Errorf("embedded postgres: binaries not found under %q (ship pgsql/ with the desktop package)", binDir)
	}
	dataPath := filepath.Join(abs, "data")
	portFile := filepath.Join(abs, "port")

	if inst, ok, err := attachRunning(binDir, dataPath, portFile); ok || err != nil {
		return inst, err
	}

	port, err := chooseFreshPort(portFile)
	if err != nil {
		return nil, fmt.Errorf("embedded postgres: pick port: %w", err)
	}
	if err := writePortFile(portFile, port); err != nil {
		return nil, fmt.Errorf("embedded postgres: save port: %w", err)
	}
	log.Printf("[embeddedpg] starting postgres on 127.0.0.1:%d", port)

	// An existing cluster is started with pg_ctl directly. The embedded-postgres
	// library deletes the data directory when its version check fails, which
	// drops every saved API key on the next launch. A missing data directory is
	// the only case that may initialise a new cluster.
	if clusterExists(dataPath) {
		if err := startExistingCluster(binDir, dataPath, port); err != nil {
			return nil, err
		}
		if err := waitUntilAccepting(port, 60*time.Second); err != nil {
			return nil, fmt.Errorf("embedded postgres: existing cluster on port %d: %w", port, err)
		}
		return newInstance(port, binDir, dataPath), nil
	}

	cfg := embeddedpostgres.DefaultConfig().
		Username("artex").
		Password("artex").
		Database("artex").
		Port(uint32(port)).
		BinariesPath(binDir).
		RuntimePath(filepath.Join(abs, "run")).
		DataPath(dataPath).
		CachePath(filepath.Join(abs, "cache")).
		Locale("C").
		Encoding("UTF8").
		StartTimeout(120 * time.Second).
		Logger(os.Stderr)

	db := embeddedpostgres.NewDatabase(cfg)
	if err := db.Start(); err != nil {
		// A racing start may have won the data directory. Use it if it answers.
		if clusterAccepting(port) {
			log.Printf("[embeddedpg] reusing postgres that became ready on 127.0.0.1:%d", port)
			return newInstance(port, binDir, dataPath), nil
		}
		return nil, fmt.Errorf("embedded postgres: start: %w", err)
	}
	return newInstance(port, binDir, dataPath), nil
}

// DSN is the loopback connection string for the instance.
func (i *Instance) DSN() string {
	if i == nil {
		return ""
	}
	return i.dsn
}

// Stop performs a fast shutdown and waits for the server to exit. A cluster
// that is already stopped is not an error: the desktop shell may call this
// after a previous quit already closed it.
func (i *Instance) Stop() error {
	if i == nil || i.binDir == "" || i.dataPath == "" {
		return nil
	}
	return stopCluster(i.binDir, i.dataPath)
}

// attachRunning returns the live cluster when this data directory's postmaster
// is already up, or when a remembered port accepts our credentials.
func attachRunning(binDir, dataPath, portFile string) (*Instance, bool, error) {
	if info, ok := readPostmaster(dataPath); ok && pgCtlRunning(binDir, dataPath) {
		if err := waitUntilAccepting(info.port, 60*time.Second); err != nil {
			return nil, false, fmt.Errorf("embedded postgres: server pid %d on port %d did not accept connections: %w", info.pid, info.port, err)
		}
		if err := writePortFile(portFile, info.port); err != nil {
			return nil, false, fmt.Errorf("embedded postgres: save port: %w", err)
		}
		log.Printf("[embeddedpg] reusing running postgres on 127.0.0.1:%d", info.port)
		return newInstance(info.port, binDir, dataPath), true, nil
	}
	seen := map[int]bool{}
	for _, port := range candidatePorts(portFile) {
		if port <= 0 || seen[port] {
			continue
		}
		seen[port] = true
		if !clusterAccepting(port) {
			continue
		}
		if err := writePortFile(portFile, port); err != nil {
			return nil, false, fmt.Errorf("embedded postgres: save port: %w", err)
		}
		log.Printf("[embeddedpg] reusing running postgres on 127.0.0.1:%d", port)
		return newInstance(port, binDir, dataPath), true, nil
	}
	return nil, false, nil
}

func newInstance(port int, binDir, dataPath string) *Instance {
	return &Instance{dsn: dsnFor(port), binDir: binDir, dataPath: dataPath}
}

func dsnFor(port int) string {
	return fmt.Sprintf("postgres://artex:artex@127.0.0.1:%d/artex?sslmode=disable", port)
}

func candidatePorts(portFile string) []int {
	saved := readPortFile(portFile)
	if saved == defaultPort {
		return []int{saved}
	}
	if saved > 0 {
		return []int{saved, defaultPort}
	}
	return []int{defaultPort}
}

// chooseFreshPort picks a port that nothing is listening on. The saved port
// wins so a clean restart comes back to the same address.
func chooseFreshPort(portFile string) (int, error) {
	for _, port := range candidatePorts(portFile) {
		if portAvailable(port) {
			return port, nil
		}
	}
	return freePort()
}

func portAvailable(port int) bool {
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return false
	}
	return ln.Close() == nil
}

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

func readPortFile(path string) int {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	n, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil || n <= 0 || n > 65535 {
		return 0
	}
	return n
}

func writePortFile(path string, port int) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(strconv.Itoa(port)), 0o644); err != nil {
		return err
	}
	// Windows rename does not replace an existing file.
	_ = os.Remove(path)
	return os.Rename(tmp, path)
}

type postmasterInfo struct {
	pid  int
	port int
}

// readPostmaster reads the port and pid recorded by a running (or crashed)
// postmaster. PostgreSQL writes the pid on line 1 and the port on line 4.
func readPostmaster(dataPath string) (postmasterInfo, bool) {
	b, err := os.ReadFile(filepath.Join(dataPath, "postmaster.pid"))
	if err != nil {
		return postmasterInfo{}, false
	}
	lines := strings.Split(strings.ReplaceAll(string(b), "\r\n", "\n"), "\n")
	if len(lines) < 4 {
		return postmasterInfo{}, false
	}
	pid, err1 := strconv.Atoi(strings.TrimSpace(lines[0]))
	port, err2 := strconv.Atoi(strings.TrimSpace(lines[3]))
	if err1 != nil || err2 != nil || pid <= 0 || port <= 0 || port > 65535 {
		return postmasterInfo{}, false
	}
	return postmasterInfo{pid: pid, port: port}, true
}

// clusterExists reports whether dir is already a Postgres data directory.
// Any PG_VERSION file counts, including one written with Windows CRLF: the
// caller must keep that directory instead of initialising a new one.
func clusterExists(dataPath string) bool {
	_, err := os.Stat(filepath.Join(dataPath, "PG_VERSION"))
	return err == nil
}

func startExistingCluster(binDir, dataPath string, port int) error {
	// pg_ctl starts postgres as its child. With CombinedOutput the child
	// inherits the stdout pipe and keeps it open after pg_ctl exits, so Wait
	// blocks forever even though the server is already accepting connections.
	// Send pg_ctl to its own log file (never share a handle with the server
	// log: PostgreSQL opens that one itself and Windows refuses a second
	// writer).
	logPath := filepath.Join(filepath.Dir(dataPath), "pg-start.log")
	ctlLogPath := filepath.Join(filepath.Dir(dataPath), "pg-ctl.log")
	logf, logErr := os.OpenFile(ctlLogPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if logErr != nil {
		return fmt.Errorf("embedded postgres: open start log %q: %w", ctlLogPath, logErr)
	}
	defer func() { _ = logf.Close() }()
	cmd := exec.Command(filepath.Join(binDir, "bin", "pg_ctl"), "start", "-w", "-t", "60", "-D", dataPath, "-l", logPath, "-o", fmt.Sprintf("-p %d", port))
	hideConsole(cmd)
	cmd.Stdout = logf
	cmd.Stderr = logf
	if err := cmd.Run(); err != nil {
		_ = logf.Sync()
		msg := ""
		if b, readErr := os.ReadFile(logPath); readErr == nil {
			msg = strings.TrimSpace(string(b))
			if len(msg) > 4000 {
				msg = msg[len(msg)-4000:]
			}
		}
		if msg == "" {
			return fmt.Errorf("embedded postgres: start existing cluster: %w", err)
		}
		return fmt.Errorf("embedded postgres: start existing cluster: %w: %s", err, msg)
	}
	return nil
}

func pgCtlRunning(binDir, dataPath string) bool {
	cmd := exec.Command(filepath.Join(binDir, "bin", "pg_ctl"), "status", "-D", dataPath)
	hideConsole(cmd)
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	return cmd.Run() == nil
}

func stopCluster(binDir, dataPath string) error {
	cmd := exec.Command(filepath.Join(binDir, "bin", "pg_ctl"), "stop", "-m", "fast", "-w", "-t", "15", "-D", dataPath)
	hideConsole(cmd)
	out, err := cmd.CombinedOutput()
	if err == nil {
		return nil
	}
	msg := strings.TrimSpace(string(out))
	if strings.Contains(strings.ToLower(msg), "no server running") {
		return nil
	}
	if msg == "" {
		return fmt.Errorf("embedded postgres: stop: %w", err)
	}
	return fmt.Errorf("embedded postgres: stop: %w: %s", err, msg)
}

func clusterAccepting(port int) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 800*time.Millisecond)
	defer cancel()
	conn, err := pgx.Connect(ctx, dsnFor(port))
	if err != nil {
		return false
	}
	err = conn.Ping(ctx)
	_ = conn.Close(ctx)
	return err == nil
}

func waitUntilAccepting(port int, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for {
		if clusterAccepting(port) {
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("timed out after %s", timeout)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func isASCII(s string) bool {
	for _, r := range s {
		if r > 0x7f {
			return false
		}
	}
	return true
}

// seedFromPackage copies pgsql/ and data-template/ from the folder holding the
// executable into the ASCII data root. Release packages keep them next to
// artex.exe; installs under Program Files are read-only, so the copy is needed.
func seedFromPackage(abs string) error {
	exe, err := os.Executable()
	if err != nil {
		return nil
	}
	pkg := filepath.Dir(exe)
	if _, statErr := os.Stat(filepath.Join(abs, "pgsql")); statErr != nil {
		// No shipped binaries means the caller's missing-binaries error is clearer.
		_ = copyTree(filepath.Join(pkg, "pgsql"), filepath.Join(abs, "pgsql"))
	}
	tpl := filepath.Join(abs, "data-template")
	if _, statErr := os.Stat(tpl); statErr != nil {
		_ = copyTree(filepath.Join(pkg, "data-template"), tpl)
	}
	data := filepath.Join(abs, "data")
	if _, statErr := os.Stat(data); os.IsNotExist(statErr) {
		if _, tplErr := os.Stat(tpl); tplErr == nil {
			if err := copyTree(tpl, data); err != nil {
				return fmt.Errorf("seed database template: %w", err)
			}
		}
	}
	return nil
}

func copyTree(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%s is not a directory", src)
	}
	return filepath.Walk(src, func(path string, fi os.FileInfo, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if fi.IsDir() {
			return os.MkdirAll(target, fi.Mode().Perm())
		}
		body, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, body, fi.Mode().Perm())
	})
}
