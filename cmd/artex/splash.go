package main

import (
	"log"
	"net"
	"net/http"
	"sync"
	"time"
)

// splashHTML is shown while the embedded PostgreSQL cluster starts. It polls
// /api/ready on the same origin and swaps to the console as soon as the real
// server takes over.
const splashHTML = `<!doctype html><meta charset="utf-8"><title>ARTEX 正在启动</title>
<style>
body{background:#101010;color:#e8e8e8;font:15px system-ui,Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;margin:0}
.box{text-align:center}h1{font-size:20px;font-weight:600;margin:0 0 10px}p{color:#9a9a9a;margin:0}
.bar{width:220px;height:3px;background:#2a2a2a;border-radius:2px;margin:22px auto 0;overflow:hidden}
.bar i{display:block;height:100%;width:40%;background:#b6f24a;animation:m 1.4s ease-in-out infinite}
@keyframes m{0%{transform:translateX(-100%)}100%{transform:translateX(350%)}}
</style>
<div class="box"><h1>ARTEX 正在启动</h1><p id="s">正在准备本地数据库…</p><div class="bar"><i></i></div></div>
<script>
const t0=Date.now();
async function tick(){
  try{const r=await fetch('/api/ready',{cache:'no-store'});if(r.ok){location.replace('/login');return}}catch(e){}
  document.getElementById('s').textContent='正在准备本地数据库… '+Math.round((Date.now()-t0)/1000)+'s';
  setTimeout(tick,1000);
}
tick();
</script>`

// startSplash serves a startup page on addr until stop is called. If the port
// is already taken the real server (or another instance) owns it, so it is a
// no-op.
func startSplash(addr string) func() {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Printf("[desktop] splash listener unavailable: %v", err)
		return func() {}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/ready" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"ready":false}`))
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(splashHTML))
	})
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = srv.Serve(ln) }()
	var once sync.Once
	return func() { once.Do(func() { _ = srv.Close() }) }
}
