package embeddedpg

import (
	"net"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func TestClusterExistsIgnoresLineEnding(t *testing.T) {
	dir := t.TempDir()
	if clusterExists(dir) {
		t.Fatal("empty directory looked like a cluster")
	}
	if err := os.WriteFile(filepath.Join(dir, "PG_VERSION"), []byte("18\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !clusterExists(dir) {
		t.Fatal("PG_VERSION with CRLF was not treated as an existing cluster")
	}
}

func TestPortFileRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "port")
	if got := readPortFile(path); got != 0 {
		t.Fatalf("missing port file = %d, want 0", got)
	}
	if err := writePortFile(path, defaultPort); err != nil {
		t.Fatal(err)
	}
	if err := writePortFile(path, 5433); err != nil {
		t.Fatal(err)
	}
	if got := readPortFile(path); got != 5433 {
		t.Fatalf("port = %d, want 5433", got)
	}
	if err := os.WriteFile(path, []byte("nope\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readPortFile(path); got != 0 {
		t.Fatalf("junk port file = %d, want 0", got)
	}
}

func TestReadPostmaster(t *testing.T) {
	dir := t.TempDir()
	if _, ok := readPostmaster(dir); ok {
		t.Fatal("missing pid file was readable")
	}
	body := "4242\n/data\n1700000000\n54329\n/tmp\n127.0.0.1\n1\n"
	if err := os.WriteFile(filepath.Join(dir, "postmaster.pid"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	info, ok := readPostmaster(dir)
	if !ok || info.pid != 4242 || info.port != 54329 {
		t.Fatalf("postmaster = %+v ok=%v", info, ok)
	}
	if err := os.WriteFile(filepath.Join(dir, "postmaster.pid"), []byte("12\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok := readPostmaster(dir); ok {
		t.Fatal("short pid file was accepted")
	}
}

func TestChooseFreshPortSkipsBusySavedPort(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	busy := ln.Addr().(*net.TCPAddr).Port
	path := filepath.Join(t.TempDir(), "port")
	if err := writePortFile(path, busy); err != nil {
		t.Fatal(err)
	}
	got, err := chooseFreshPort(path)
	if err != nil {
		t.Fatal(err)
	}
	if got == busy {
		t.Fatalf("chose busy port %d", got)
	}
	if got <= 0 || got > 65535 {
		t.Fatalf("port %d out of range", got)
	}
}

func TestCandidatePortsPreferSaved(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "port")
	if err := writePortFile(path, 5433); err != nil {
		t.Fatal(err)
	}
	got := candidatePorts(path)
	if len(got) != 2 || got[0] != 5433 || got[1] != defaultPort {
		t.Fatalf("candidates = %v", got)
	}
	if err := writePortFile(path, defaultPort); err != nil {
		t.Fatal(err)
	}
	got = candidatePorts(path)
	if len(got) != 1 || got[0] != defaultPort {
		t.Fatalf("default candidates = %v", got)
	}
}

func TestClusterAcceptingClosedPort(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	if clusterAccepting(port) {
		t.Fatalf("closed port %s looked like the embedded database", strconv.Itoa(port))
	}
}

func TestPgCtlHelpersMissingBinary(t *testing.T) {
	dir := t.TempDir()
	if pgCtlRunning(dir, dir) {
		t.Fatal("missing pg_ctl reported a running server")
	}
	if err := stopCluster(dir, dir); err == nil {
		t.Fatal("missing pg_ctl stop succeeded")
	}
}
