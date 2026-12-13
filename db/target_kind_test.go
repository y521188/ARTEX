package db

import "testing"

func TestNormalizeTargetKind(t *testing.T) {
	kind, err := NormalizeTargetKind("")
	if err != nil || kind != TargetKindWeb {
		t.Fatalf("empty = %q %v", kind, err)
	}
	kind, err = NormalizeTargetKind(" LOCAL_APP ")
	if err != nil || kind != TargetKindLocalApp {
		t.Fatalf("local_app = %q %v", kind, err)
	}
	if _, err := NormalizeTargetKind("win32"); err == nil {
		t.Fatal("unknown kind must be rejected")
	}
}
