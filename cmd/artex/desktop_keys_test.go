package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAdoptDesktopKeyDirCopiesOnce(t *testing.T) {
	t.Setenv("ARTEX_JWT_KEY_DIR", "")
	root := t.TempDir()
	pgDir := filepath.Join(root, "pg")
	legacy := filepath.Join(root, "app")
	if err := os.MkdirAll(legacy, 0o700); err != nil {
		t.Fatal(err)
	}
	const original = "desktop-secret-key\n"
	if err := os.WriteFile(filepath.Join(legacy, "secret.key"), []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := adoptDesktopKeyDir(pgDir, legacy); err != nil {
		t.Fatal(err)
	}
	stable := filepath.Join(root, "keys")
	got, err := os.ReadFile(filepath.Join(stable, "secret.key"))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != original {
		t.Fatalf("copied key = %q", got)
	}
	if os.Getenv("ARTEX_JWT_KEY_DIR") != stable {
		t.Fatalf("key dir = %q, want %q", os.Getenv("ARTEX_JWT_KEY_DIR"), stable)
	}

	if err := os.WriteFile(filepath.Join(legacy, "secret.key"), []byte("replaced\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ARTEX_JWT_KEY_DIR", "")
	if err := adoptDesktopKeyDir(pgDir, legacy); err != nil {
		t.Fatal(err)
	}
	got, err = os.ReadFile(filepath.Join(stable, "secret.key"))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != original {
		t.Fatalf("second start replaced the key with %q", got)
	}
}

func TestAdoptDesktopKeyDirKeepsExplicitDir(t *testing.T) {
	chosen := t.TempDir()
	t.Setenv("ARTEX_JWT_KEY_DIR", chosen)
	if err := adoptDesktopKeyDir(filepath.Join(t.TempDir(), "pg"), t.TempDir()); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("ARTEX_JWT_KEY_DIR") != chosen {
		t.Fatalf("explicit key dir changed to %q", os.Getenv("ARTEX_JWT_KEY_DIR"))
	}
}
