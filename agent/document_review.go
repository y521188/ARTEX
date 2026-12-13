package agent

import (
	"context"
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"

	actool "github.com/Autumn-27/norma/tool"
)

//go:embed documentreview/SKILL.md
var documentReviewSkill string

const reviewLimit = 64 << 10

var reviewTopics = map[string]map[string][]string{
	"policy": {
		"registration": {"实名", "注册", "资格", "registration", "eligibility", "identity verification"},
		"rewards":      {"奖金", "奖励", "赏金", "支付", "reward", "bounty", "payout"},
		"disclosure":   {"披露", "公开", "保密", "disclos", "confidential", "publish"},
		"submission":   {"提交", "受理", "附件", "submit", "submission", "attachment"},
	},
	"report": {
		"title":       {"标题", "title:", "# "},
		"summary":     {"摘要", "概述", "描述", "summary", "description"},
		"impact":      {"影响", "impact"},
		"evidence":    {"证据", "附件", "截图", "evidence", "attachment", "screenshot", "!["},
		"remediation": {"修复", "建议", "remediation", "recommendation", "mitigation"},
		"placeholder": {"待补", "待填", "todo", "tbd", "placeholder"},
	},
}

var reviewPrivate = regexp.MustCompile(`(?i)(authorization|cookie|password|token|api[_-]?key|密码|密钥)\s*[:=：]|-----BEGIN [A-Z ]*PRIVATE KEY-----|[\w.+-]+@[\w.-]+\.[a-z]{2,}`)

func documentReviewTool() actool.CoreTool {
	schema := obj(map[string]any{
		"kind": map[string]any{"type": "string", "enum": []string{"policy", "report"}},
		"text": str("Supplied text, up to 64 KiB. Mask private values first, preserving labels and line breaks. Never pass credentials."),
	}, "kind", "text")
	schema["additionalProperties"] = false
	description := "For a specific public policy URL use WebFetch first; if inaccessible request pasted text. Returns 1-based line hints, capped at 20 per topic.\n" + documentReviewSkill
	return readTool("review_document", description, schema, runDocumentReview)
}

func runDocumentReview(ctx context.Context, raw json.RawMessage) (actool.Result, error) {
	var in struct{ Kind, Text string }
	if json.Unmarshal(raw, &in) != nil || reviewTopics[in.Kind] == nil || strings.TrimSpace(in.Text) == "" || len(in.Text) > reviewLimit {
		return actool.Errorf("Expected policy or report and non-empty text up to 64 KiB"), nil
	}
	hits := map[string][]int{}
	for topic := range reviewTopics[in.Kind] {
		hits[topic] = []int{}
	}
	hits["possible_private_data"] = []int{}
	truncated := false
	record := func(key string, n int) {
		if len(hits[key]) >= 20 {
			truncated = true
			return
		}
		hits[key] = append(hits[key], n)
	}
	for i, line := range strings.Split(in.Text, "\n") {
		if err := ctx.Err(); err != nil {
			return actool.Result{}, err
		}
		if reviewPrivate.MatchString(line) {
			record("possible_private_data", i+1)
		}
		line = strings.ToLower(strings.TrimSpace(line))
		for topic, words := range reviewTopics[in.Kind] {
			for _, word := range words {
				if (word == "# " && strings.HasPrefix(line, word)) || (word != "# " && strings.Contains(line, word)) {
					record(topic, i+1)
					break
				}
			}
		}
	}
	return jsonResult(map[string]any{"kind": in.Kind, "line_hints": hits, "truncated": truncated})
}
