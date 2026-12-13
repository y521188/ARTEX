package server

import (
	"fmt"
	"log"
	"strings"

	"github.com/Autumn-27/artex/agent"
	"github.com/Autumn-27/artex/db"
)

// enterBlockedOnHuman persists the handoff, pauses the engine, and leaves a
// transcript line the operator can see. Waiting does not consume the timeout:
// the row is paused, and the deadline coordinator will not settle this status.
func (s *Server) enterBlockedOnHuman(t *Task, req agent.HumanBlockRequest) error {
	if t == nil {
		return fmt.Errorf("task not found")
	}
	if isTerminalStatus(t.lifecycleSnapshot().Status) {
		return fmt.Errorf("a finished task cannot wait on a person")
	}
	block := db.HumanBlock{Ask: req.Ask, Expect: req.Expect, Surface: req.Surface}
	if err := s.m.BlockOnHuman(t.ID, block); err != nil {
		return err
	}
	s.engine.Pause(t.ID, agent.AbortBlockedOnHuman)
	s.cancelTaskChat(t.ID, agent.AbortChatPausedWithTask)
	s.engine.emitActivity(t, db.Activity{
		Worker:  "system",
		Kind:    "text",
		Summary: "Waiting on you: " + req.Ask,
		Detail:  "Send back: " + req.Expect,
	})
	log.Printf("[task] #%s blocked_on_human surface=%s", t.ID, req.Surface)
	go s.reconcileConcurrency()
	return nil
}

// resumeBlockedTask leaves blocked_on_human when the operator replies. The
// reply is stored as a hint so the planner cites it, then the normal resume
// path shifts the timeout clock forward by the wait.
func (s *Server) resumeBlockedTask(t *Task, turn taskChatTurn) error {
	if t == nil || t.lifecycleSnapshot().Status != db.StatusBlockedOnHuman {
		return nil
	}
	if _, err := s.applyTaskControl(t, "resume"); err != nil {
		return err
	}
	text := humanReturnHint(turn)
	if text == "" || t.Store == nil {
		return nil
	}
	if _, err := t.Store.AddNode(db.KindHint, map[string]any{"text": text}, 0, "active", "human", nil); err != nil {
		log.Printf("[task] #%s human-return hint: %v", t.ID, err)
		return nil
	}
	t.NotifyHint("human", []string{text})
	return nil
}

func (s *Server) findingTaskIsLocalApp(finding *db.DBFinding) bool {
	if finding == nil || finding.TaskID == nil || *finding.TaskID <= 0 {
		return false
	}
	id := fmt.Sprintf("%d", *finding.TaskID)
	if t, ok := s.m.Task(id); ok {
		return t.lifecycleSnapshot().TargetKind == db.TargetKindLocalApp
	}
	stored, err := s.m.PG().GetTask(*finding.TaskID)
	return err == nil && stored != nil && stored.TargetKind == db.TargetKindLocalApp
}

func humanReturnHint(turn taskChatTurn) string {
	var paths []string
	for _, att := range turn.Attachments {
		if p := strings.TrimSpace(att.Abs); p != "" {
			paths = append(paths, p)
			continue
		}
		if p := strings.TrimSpace(att.Path); p != "" {
			paths = append(paths, p)
		}
	}
	msg := strings.TrimSpace(turn.Message)
	if msg == "" && len(paths) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("Operator reply while the task was blocked_on_human. Cite this material in the next conclusion.\n")
	if msg != "" {
		b.WriteString("Message: ")
		b.WriteString(msg)
		b.WriteString("\n")
	}
	if len(paths) > 0 {
		b.WriteString("Attachments:\n")
		for _, p := range paths {
			b.WriteString(p)
			b.WriteString("\n")
		}
	}
	return b.String()
}
