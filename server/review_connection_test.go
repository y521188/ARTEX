package server

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

type reviewTestTransport func(*http.Request) (*http.Response, error)

func (f reviewTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestReviewModelLookupDoesNotForwardCredentials(t *testing.T) {
	old := reviewClient
	t.Cleanup(func() { reviewClient = old })
	var calls int
	reviewClient = &http.Client{
		CheckRedirect: old.CheckRedirect,
		Transport: reviewTestTransport(func(r *http.Request) (*http.Response, error) {
			calls++
			if r.URL.String() != "https://api.openai.com/v1/models" || r.Header.Get("Authorization") != "Bearer test-key" {
				t.Fatalf("unexpected provider request to %s", r.URL)
			}
			return &http.Response{
				StatusCode: 302,
				Header:     http.Header{"Location": {"https://example.com"}},
				Body:       io.NopCloser(strings.NewReader("test-key")),
			}, nil
		}),
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/review/models", strings.NewReader(`{"provider":"openai","api_key":"test-key"}`))
	(&Server{}).reviewModels(w, r)
	if calls != 1 || w.Code != 502 || strings.Contains(w.Body.String(), "test-key") {
		t.Fatalf("calls=%d code=%d: credentials must not follow redirects or appear in errors", calls, w.Code)
	}
}

func TestReviewModelsListsTextModels(t *testing.T) {
	old := reviewClient
	t.Cleanup(func() { reviewClient = old })
	reviewClient = &http.Client{
		Transport: reviewTestTransport(func(_ *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: 200,
				Body:       io.NopCloser(strings.NewReader(`{"data":[{"id":"gpt-b"},{"id":"gpt-a"},{"id":"gpt-a-transcribe"},{"id":"text-embedding-3-large"}]}`)),
			}, nil
		}),
	}
	models, err := (reviewCredentials{Provider: "openai", Key: "test-key"}).models(context.Background())
	if err != nil || !slices.Equal(models, []string{"gpt-a", "gpt-b"}) {
		t.Fatalf("models=%v err=%v", models, err)
	}
}
