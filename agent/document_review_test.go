package agent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestDocumentReview(t *testing.T) {
	tool := documentReviewTool()
	if !tool.IsReadOnly(nil) {
		t.Fatal("must be read-only")
	}
	for _, tc := range []struct{ kind, text, expected string }{
		{"policy", "实名注册\nReward conditions\n保密要求\nSubmit online", `"rewards":[2]`},
		{"report", "# Title\n密码：PRIVATE_SAMPLE\nEvidence: TBD\nexample@example.org", `"possible_private_data":[2,4]`},
		{"report", strings.Repeat("TODO\n", 21), `"truncated":true`},
		{"report", " ", ""}, {"other", "test", ""}, {"policy", strings.Repeat("a", reviewLimit+1), ""},
	} {
		raw, _ := json.Marshal(map[string]string{"kind": tc.kind, "text": tc.text})
		res, err := tool.Call(context.Background(), raw, nil)
		s := res.Flatten()
		if err != nil || res.IsError != (tc.expected == "") || !strings.Contains(s, tc.expected) || strings.Contains(s, "PRIVATE_SAMPLE") || strings.Contains(s, "example.org") {
			t.Fatalf("%s expected %q, error %v, result %.300s", tc.kind, tc.expected, err, s)
		}
	}
}
