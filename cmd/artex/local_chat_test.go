package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Autumn-27/artex/localstore"
)

func seedLocalModel(t *testing.T, st *localstore.Store, baseURL string) {
	t.Helper()
	ctx := context.Background()
	for key, value := range map[string]string{
		"llm.provider": "compatible",
		"llm.model":    "test-model",
		"llm.base_url": baseURL,
	} {
		if err := st.SetSetting(ctx, key, value); err != nil {
			t.Fatalf("SetSetting(%s): %v", key, err)
		}
	}
	if err := st.SetSecret(ctx, "llm.api_key", "sk-test-123456"); err != nil {
		t.Fatalf("SetSecret: %v", err)
	}
}

func TestLocalChatStreamsAndPersists(t *testing.T) {
	st, err := localstore.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chat/completions" {
			http.NotFound(w, r)
			return
		}
		if got := r.Header.Get("Authorization"); got != "Bearer sk-test-123456" {
			t.Errorf("authorization = %q", got)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer fake.Close()
	seedLocalModel(t, st, fake.URL)

	h := localHandler(st)
	req := httptest.NewRequest(http.MethodPost, "/api/local/chat", strings.NewReader(`{"message":"hi"}`))
	req.Host = "127.0.0.1:8790"
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rr.Code, rr.Body.String())
	}
	body := rr.Body.String()
	if !strings.Contains(body, "event: delta") || !strings.Contains(body, `"text":"Hel"`) {
		t.Fatalf("missing delta events: %s", body)
	}
	if !strings.Contains(body, "event: done") {
		t.Fatalf("missing done event: %s", body)
	}
	ctx := context.Background()
	convs, err := st.ListConversations(ctx, 10)
	if err != nil || len(convs) != 1 {
		t.Fatalf("conversations = %v, %v", convs, err)
	}
	msgs, err := st.ListMessages(ctx, convs[0].ID, 10)
	if err != nil || len(msgs) != 2 {
		t.Fatalf("messages = %v, %v", msgs, err)
	}
	if msgs[0].Content != "hi" || msgs[1].Role != "assistant" || msgs[1].Content != "Hello" {
		t.Fatalf("unexpected messages: %+v", msgs)
	}
}

func TestLocalChatProviderError(t *testing.T) {
	st, err := localstore.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, `{"error":{"message":"bad key"}}`, http.StatusUnauthorized)
	}))
	defer fake.Close()
	seedLocalModel(t, st, fake.URL)

	h := localHandler(st)
	req := httptest.NewRequest(http.MethodPost, "/api/local/chat", strings.NewReader(`{"message":"hi"}`))
	req.Host = "127.0.0.1:8790"
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	body := rr.Body.String()
	if !strings.Contains(body, "event: error") || !strings.Contains(body, "401") {
		t.Fatalf("missing provider error: %s", body)
	}
	msgs, _ := st.ListMessages(context.Background(), 1, 10)
	for _, m := range msgs {
		if m.Role == "assistant" {
			t.Fatalf("assistant reply persisted after an error: %+v", msgs)
		}
	}
}
