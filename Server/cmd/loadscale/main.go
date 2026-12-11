// Command loadscale is the scale profile's load driver: 1,000 to 2,000 people
// online, chatting, changing status, signing in in a rush and reconnecting all
// at once, against one OwnCord server. It runs the same windows, traffic model
// and gates as the scale profile of Server/scripts/k6/ws-load.js and writes
// the same k6-summary.json, so its runs and the k6 ones compare. It exists
// because k6 spent its two CPUs before the server did at 2,000 connections:
// a goroutine per socket costs a fraction of a JavaScript VU.
//
// Usage (the workflow sets the K6_* variables, the same names k6 reads):
//
//	go run ./cmd/loadscale -insecure-skip-tls-verify -summary reports/k6-summary.json
//
// Exit status: 0 when every gate held, 99 when one did not (k6's code for a
// missed threshold), 1 when the run could not start.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const exitThresholds = 99

// generatorStats describes the driver itself, so a reader can tell a run the
// generator limited from one the server did.
type generatorStats struct {
	GOMAXPROCS    int   `json:"gomaxprocs"`
	MaxGoroutines int64 `json:"max_goroutines"`
}

func main() {
	summaryPath := flag.String("summary", "reports/k6-summary.json", "where to write the k6-shaped summary")
	insecure := flag.Bool("insecure-skip-tls-verify", false, "accept the server's certificate unchecked (a self-signed server under test), as k6's flag of the same name")
	flag.Parse()
	p, err := loadPlan(os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, "loadscale:", err)
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := execute(ctx, p, newClients(*insecure), *summaryPath)
	stop()
	os.Exit(code)
}

func execute(ctx context.Context, p *plan, c *clients, summaryPath string) int {
	r := &run{p: p, c: c, m: newRegistry(), startMS: time.Now().UnixMilli(), burst: &loginTimeline{}}
	fmt.Printf("loadscale: %d connections over %d channels, %d logins, %d s run (GOMAXPROCS %d)\n",
		p.peak, len(p.channels), p.logins, p.totalS(), runtime.GOMAXPROCS(0))
	gen := r.drive(ctx)
	runMS := time.Now().UnixMilli() - r.startMS
	doc, failed := buildSummary(p, r.m, r.startMS, runMS, gen)
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		fmt.Fprintln(os.Stderr, "loadscale: encoding the summary:", err)
		return 1
	}
	if err := os.MkdirAll(filepath.Dir(summaryPath), 0o750); err != nil {
		fmt.Fprintln(os.Stderr, "loadscale:", err)
		return 1
	}
	if err := os.WriteFile(summaryPath, raw, 0o600); err != nil {
		fmt.Fprintln(os.Stderr, "loadscale:", err)
		return 1
	}
	// The whole summary goes to stdout too, as k6's handleSummary does, so a
	// run's log carries every figure even when its artifact cannot be fetched.
	fmt.Println(string(raw))
	printWindows(doc)
	fmt.Print(r.burst.String())
	if len(failed) > 0 {
		for _, f := range failed {
			fmt.Println("threshold missed:", f)
		}
		return exitThresholds
	}
	fmt.Println("every threshold held")
	return 0
}

// drive runs the cohort, the login burst and the observer for the whole run.
func (r *run) drive(ctx context.Context) generatorStats {
	ctx, cancel := context.WithDeadline(ctx, time.UnixMilli(r.startMS+int64(r.p.totalS())*1000))
	defer cancel()
	var wg sync.WaitGroup
	wg.Go(func() { r.observe(ctx) })
	wg.Go(func() { r.loginBurst(ctx) })
	for vu := 1; vu <= r.p.peak; vu++ {
		u := r.newUser(vu)
		wg.Go(func() { u.live(ctx) })
	}
	var peak atomic.Int64
	wg.Go(func() {
		for sleepCtx(ctx, 5*time.Second) {
			if n := int64(runtime.NumGoroutine()); n > peak.Load() {
				peak.Store(n)
			}
		}
	})
	wg.Wait()
	return generatorStats{GOMAXPROCS: runtime.GOMAXPROCS(0), MaxGoroutines: peak.Load()}
}

func printWindows(doc map[string]any) {
	lm, _ := doc["load_measurement"].(map[string]any)
	windows, _ := lm["windows"].([]map[string]any)
	show := func(v any) string {
		t, ok := v.(trendView)
		if !ok || t.Count == 0 {
			return "-"
		}
		return fmt.Sprintf("p95 %.0f ms (n=%d)", *t.P95, t.Count)
	}
	for _, w := range windows {
		fmt.Printf("%-9s ack %-22s delivery %-22s ready %-22s login %s\n",
			w["phase"], show(w["acknowledgement"]), show(w["delivery"]), show(w["ready"]), show(w["login"]))
	}
	herd, _ := json.Marshal(lm["herd"])
	burst, _ := json.Marshal(lm["login_burst"])
	fmt.Printf("herd %s\nlogin burst %s\n", herd, burst)
}
