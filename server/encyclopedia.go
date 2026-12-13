package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

var encyclopediaClient = &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type wikiEntry struct {
	ID        int64  `json:"pageid"`
	Title     string `json:"title"`
	Revision  int64  `json:"lastrevid"`
	Extract   string `json:"extract"`
	Index     int    `json:"index"`
	Revisions []struct {
		Timestamp string `json:"timestamp"`
	} `json:"revisions"`
}

func encyclopedia(client *http.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		p := r.URL.Query()
		lang, q, ids := p.Get("lang"), strings.TrimSpace(p.Get("q")), p.Get("ids")
		invalid := func() { http.Error(w, "Invalid encyclopedia query", 400) }
		if (lang != "en" && lang != "zh") || (ids == "") == (q == "") || len([]rune(q)) > 120 {
			invalid()
			return
		}
		v := url.Values{"action": {"query"}, "format": {"json"}, "formatversion": {"2"}, "prop": {"info|revisions"}, "rvprop": {"timestamp"}}
		if ids != "" {
			list := strings.Split(ids, ",")
			if len(list) > 20 {
				invalid()
				return
			}
			for _, s := range list {
				n, err := strconv.ParseUint(s, 10, 52)
				if err != nil || n == 0 {
					invalid()
					return
				}
			}
			v.Set("pageids", strings.Join(list, "|"))
		} else {
			v.Set("generator", "search")
			v.Set("gsrsearch", q)
			v.Set("gsrlimit", "6")
			v.Set("gsrnamespace", "0")
			v.Set("prop", "info|revisions|extracts")
			v.Set("exintro", "1")
			v.Set("explaintext", "1")
			v.Set("exchars", "240")
			v.Set("exlimit", "6")
		}
		req, err := http.NewRequestWithContext(r.Context(), "GET", "https://"+lang+".wikipedia.org/w/api.php?"+v.Encode(), nil)
		if err != nil {
			invalid()
			return
		}
		req.Header.Set("User-Agent", "ARTEX-Reader/1.0 (local desktop encyclopedia reader)")
		fail := func() { http.Error(w, "Wikipedia unavailable", 502) }
		res, err := client.Do(req)
		if err != nil {
			fail()
			return
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			fail()
			return
		}
		var data struct {
			Error         json.RawMessage
			BatchComplete bool
			Query         struct{ Pages []wikiEntry }
		}
		if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&data) != nil || data.Error != nil || (!data.BatchComplete && data.Query.Pages == nil) {
			fail()
			return
		}
		pages := make([]wikiEntry, 0, len(data.Query.Pages))
		for _, a := range data.Query.Pages {
			if a.ID > 0 && a.Revision > 0 && a.Title != "" {
				pages = append(pages, a)
			}
		}
		sort.SliceStable(pages, func(i, j int) bool { return pages[i].Index < pages[j].Index })
		writeJSON(w, 200, pages)
	}
}
