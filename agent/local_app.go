package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/Autumn-27/artex/db"
	actool "github.com/Autumn-27/norma/tool"
)

// HumanBlockRequest is what a local-app run asks a person to do, and what that
// person should send back, before the task will continue.
type HumanBlockRequest struct {
	Ask     string
	Expect  string
	Surface string
}

const maxHumanBlockRunes = 4000

// LocalAppDiscipline is appended to the planner and worker prompts when the
// task's target_kind is local_app. It is code-owned so a database prompt that
// was seeded earlier still receives it.
const LocalAppDiscipline = `

Local desktop app audit (target_kind=local_app). This block overrides generic web-pentest habits for this task.

Scope. Electron-family apps only. Read the install directory, config, and local ports. Do not send requests anywhere except 127.0.0.1. Do not contact the vendor. Do not change login state. Do not click the GUI. File changes and clicks are done by the person; if you need one, stop.

Six checks, one goal each: install directory, config, credential files, update chain, renderer settings, local ports and processes. Use the local-app-static skill. For a byte-range look at a binary, use the ghidra skill and write one grep-able slice file of the functions inside that range. For a behavior check, use the cdp-drive skill only against 127.0.0.1, and only to observe.

Ledger. If the task attachments include an older ledger or report, read it before you conclude. A fact already recorded there is not a new finding. If it disagrees with what you measure now, say the old conclusion and the new measurement.

Findings. Every report_finding on this task must set surface (S, W, D, or R), confidence (reproduced, code-level, design-risk, or unable), and verdict (reproduced, not-reproduced, or unable). confidence=reproduced is allowed only with verdict=reproduced, and only after you ran it in this task. Seeing it in code is code-level with verdict=not-reproduced. If you could not run the check, verdict=unable. Never treat "I did not find it" as "it does not exist".

Evidence. The evidence text must contain a command: line, an output: line (a short summary), and a sha256 of the file. Do not paste secrets, tokens, or private keys. Record the path, the size, and the hash.

Report. The written report must contain a Scope statement (范围声明), one of the three verdicts, and the sha256. update_finding_report rejects a local_app report that omits them.

When a person must act. Call block_on_human with what they should do and what they should send back. Then stop. Waiting does not spend the task timeout. When they reply, cite the attachment paths on the hint. Do not invent their result.`

// LocalAppGoalsTail is appended to goal decomposition for a local_app task.
// The six checks are the deliverables, even when the operator wrote one sentence.
const LocalAppGoalsTail = `

This task is a local desktop app audit (target_kind=local_app). For this task the six checks below ARE the final deliverables, not attack steps. Register exactly these six goals with set_goals. Copy the concrete install path from the task goal or description into each sentence. If no path was given, say "the install path named by the operator" and do not invent one. Also register one deny constraint: no requests except to 127.0.0.1, no vendor contact, no login-state changes, no GUI clicks by the agent.

1. Inventory the install directory: file list, signature, and sha256 of the named binaries.
2. Review local config files for risky settings.
3. Locate credential material on disk. The deliverable is path, size, and sha256 only.
4. Review the update chain configuration.
5. Review renderer settings such as webPreferences.
6. Review local listening ports and the processes that own them.

Each goal is met only by a finding, or by an explicit unable verdict, that carries the command, a short output summary, and a sha256. Do not add a seventh goal.`

var (
	sha256Label = regexp.MustCompile(`(?i)sha-?256`)
	sha256Hex   = regexp.MustCompile(`(?i)\b[a-f0-9]{64}\b`)
	commandLine = regexp.MustCompile(`(?i)(?:^|\n)\s*(?:command|命令)\s*[:：]`)
	outputLine  = regexp.MustCompile(`(?i)(?:^|\n)\s*(?:output|输出摘要|输出)\s*[:：]`)
	scopePhrase = regexp.MustCompile(`(?i)范围声明|scope statement`)
)

// ValidateLocalAppFinding checks the tags and evidence a local_app finding must carry.
func ValidateLocalAppFinding(surface, confidence, verdict, evidence string) error {
	switch strings.ToUpper(strings.TrimSpace(surface)) {
	case "S", "W", "D", "R":
	default:
		return fmt.Errorf("local_app finding requires surface S, W, D, or R")
	}
	confidence = strings.TrimSpace(confidence)
	verdict = strings.TrimSpace(verdict)
	switch confidence {
	case "reproduced", "code-level", "design-risk", "unable":
	default:
		return fmt.Errorf("local_app finding requires confidence reproduced, code-level, design-risk, or unable")
	}
	switch verdict {
	case "reproduced", "not-reproduced", "unable":
	default:
		return fmt.Errorf("local_app finding requires verdict reproduced, not-reproduced, or unable")
	}
	if confidence == "reproduced" && verdict != "reproduced" {
		return fmt.Errorf("confidence reproduced is only valid with verdict reproduced")
	}
	if confidence == "unable" && verdict != "unable" {
		return fmt.Errorf("confidence unable is only valid with verdict unable")
	}
	if verdict == "reproduced" && confidence != "reproduced" {
		return fmt.Errorf("verdict reproduced is only valid with confidence reproduced")
	}
	if !commandLine.MatchString(evidence) || !outputLine.MatchString(evidence) {
		return fmt.Errorf("local_app evidence must include a command: line and an output: line")
	}
	if !sha256Label.MatchString(evidence) || !sha256Hex.MatchString(evidence) {
		return fmt.Errorf("local_app evidence must include a sha256 and its 64-character hex digest")
	}
	return nil
}

// FormatLocalAppEvidence prefixes the structured tags so later readers can see them
// without a separate column.
func FormatLocalAppEvidence(surface, confidence, verdict, evidence string) string {
	return fmt.Sprintf("surface: %s\nconfidence: %s\nverdict: %s\n%s",
		strings.ToUpper(strings.TrimSpace(surface)), strings.TrimSpace(confidence), strings.TrimSpace(verdict), strings.TrimSpace(evidence))
}

// ValidateLocalAppReport checks the written report for a scope statement, a
// three-state verdict, and a file hash.
func ValidateLocalAppReport(report string) error {
	if !scopePhrase.MatchString(report) {
		return fmt.Errorf("local_app report must contain a Scope statement (范围声明)")
	}
	if !hasVerdict(report) {
		return fmt.Errorf("local_app report must state one verdict: reproduced (已复现), not reproduced (未复现), or unable to test (无法测)")
	}
	if !sha256Label.MatchString(report) || !sha256Hex.MatchString(report) {
		return fmt.Errorf("local_app report must include a sha256 and its 64-character hex digest")
	}
	return nil
}

func hasVerdict(report string) bool {
	lower := strings.ToLower(report)
	if strings.Contains(report, "未复现") || strings.Contains(report, "无法测") || strings.Contains(report, "已复现") {
		return true
	}
	return strings.Contains(lower, "not-reproduced") || strings.Contains(lower, "not reproduced") ||
		strings.Contains(lower, "unable to test") || strings.Contains(lower, "unable") ||
		strings.Contains(lower, "reproduced")
}

// NormalizeHumanBlock checks a handoff request. Surface may be empty; when set
// it is one of S, W, D, R, or H (the human face).
func NormalizeHumanBlock(ask, expect, surface string) (HumanBlockRequest, error) {
	ask = strings.TrimSpace(ask)
	expect = strings.TrimSpace(expect)
	surface = strings.ToUpper(strings.TrimSpace(surface))
	if ask == "" || expect == "" {
		return HumanBlockRequest{}, fmt.Errorf("block_on_human requires ask and expect")
	}
	if utf8.RuneCountInString(ask) > maxHumanBlockRunes || utf8.RuneCountInString(expect) > maxHumanBlockRunes {
		return HumanBlockRequest{}, fmt.Errorf("block_on_human ask and expect must be at most %d characters", maxHumanBlockRunes)
	}
	switch surface {
	case "", "S", "W", "D", "R", "H":
	default:
		return HumanBlockRequest{}, fmt.Errorf("block_on_human surface must be S, W, D, R, or H")
	}
	return HumanBlockRequest{Ask: ask, Expect: expect, Surface: surface}, nil
}

func (t *ToolSet) blockOnHuman() actool.CoreTool {
	return writeTool("block_on_human",
		"Stop this task until a person does something you must not do yourself (start the app, click the GUI, sign in, or copy a file back). Pass ask (what they do) and expect (what they send back: a path, a screenshot, or a hash). The task status becomes blocked_on_human, the timeout clock pauses, and you must stop this run. Their reply resumes the task and is cited as a hint. Do not use this to skip a check you can do read-only.",
		obj(map[string]any{
			"ask":     str("what the person should do, as one concrete action"),
			"expect":  str("what they should send back, and where it will be attached"),
			"surface": str("optional face this wait belongs to: S, W, D, R, or H"),
		}, "ask", "expect"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			var a struct {
				Ask     string `json:"ask"`
				Expect  string `json:"expect"`
				Surface string `json:"surface"`
			}
			if err := json.Unmarshal(in, &a); err != nil {
				return actool.Errorf("invalid input: " + err.Error()), nil
			}
			req, err := NormalizeHumanBlock(a.Ask, a.Expect, a.Surface)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if t.humanBlock == nil {
				return actool.Errorf("block_on_human is only available inside a task run"), nil
			}
			if err := t.humanBlock(req); err != nil {
				return actool.Errorf(err.Error()), nil
			}
			return actool.Text("task is now blocked_on_human. Stop this run. The person's reply will resume it."), nil
		})
}

// SetHumanBlock wires the server callback that parks the task. Nil means the
// tool reports that it is unavailable.
func (t *ToolSet) SetHumanBlock(fn func(HumanBlockRequest) error) { t.humanBlock = fn }

// SetAuditKind records the task target kind for this run. Only local_app
// enforces the finding tags.
func (t *ToolSet) SetAuditKind(kind string) { t.auditKind = kind }

func (t *ToolSet) localAppAudit() bool {
	return t != nil && t.auditKind == db.TargetKindLocalApp
}
