//go:build !windows

package embeddedpg

import "os/exec"

func hideConsole(cmd *exec.Cmd) {}
