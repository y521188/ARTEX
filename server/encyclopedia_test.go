package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type wikiTransport func(*http.Request) (*http.Response, error)

func (f wikiTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestEncyclopedia(t *testing.T) {
	for _, tc := range []struct {
		query, body string
		code        int
	}{
		{"lang=other&q=x", "", 400}, {"lang=en&ids=1,x", "", 400}, {"lang=en&ids=3&q=x", "", 400},
		{"lang=zh&q=月球", `{"batchcomplete":true}`, 200},
		{"lang=en&ids=1,2", `{"query":{"pages":[{"missing":true},{"pageid":2,"lastrevid":10,"title":"Moon"}]}}`, 200},
		{"lang=en&q=Moon", `{"error":{"code":"busy"}}`, 502},
	} {
		h := encyclopedia(&http.Client{Transport: wikiTransport(func(r *http.Request) (*http.Response, error) {
			if tc.code == 400 || r.URL.Host != tc.query[5:7]+".wikipedia.org" || (strings.Contains(tc.query, "ids=") && r.URL.Query().Get("pageids") != "1|2") {
				t.Fatal(r.URL)
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})})
		w := httptest.NewRecorder()
		h(w, httptest.NewRequest("GET", "/?"+tc.query, nil))
		if w.Code != tc.code || (tc.code == 200 && strings.Contains(tc.query, "ids=") && (!strings.Contains(w.Body.String(), "Moon") || strings.Contains(w.Body.String(), `"pageid":0`))) {
			t.Fatal(tc.query, w.Code, w.Body.String())
		}
	}
}
