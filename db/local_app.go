package db

import (
	"fmt"
	"strings"
)

const (
	// TargetKindWeb is the default: an HTTP assessment.
	TargetKindWeb = "web"
	// TargetKindLocalApp is a read-only audit of an Electron-family desktop install.
	TargetKindLocalApp = "local_app"
	// StatusBlockedOnHuman parks a task until a person does a step the agent must not do.
	StatusBlockedOnHuman = "blocked_on_human"
)

// ErrTargetKindInvalid is returned when a caller sends a target_kind other than
// web or local_app.
var ErrTargetKindInvalid = fmt.Errorf("target_kind must be web or local_app")

// HumanBlock is the structured handoff stored while a task is blocked_on_human.
type HumanBlock struct {
	Ask     string `json:"ask"`
	Expect  string `json:"expect"`
	Surface string `json:"surface,omitempty"`
}

// NormalizeTargetKind maps empty to web. Comparison is case-insensitive.
func NormalizeTargetKind(kind string) (string, error) {
	kind = strings.ToLower(strings.TrimSpace(kind))
	if kind == "" {
		return TargetKindWeb, nil
	}
	switch kind {
	case TargetKindWeb, TargetKindLocalApp:
		return kind, nil
	default:
		return "", ErrTargetKindInvalid
	}
}
