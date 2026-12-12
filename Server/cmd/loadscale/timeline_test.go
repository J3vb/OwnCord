package main

import (
	"strings"
	"testing"
	"time"
)

func TestLoginTimelineBucketsRepliesAndGiveUps(t *testing.T) {
	var tl loginTimeline
	tl.begin()
	tl.add("ok", tl.start.Add(time.Second))
	tl.add("busy", tl.start.Add(6*time.Second))
	tl.add("busy", tl.start.Add(7*time.Second))
	tl.add("giveup", tl.start)
	got := tl.String()
	for _, want := range []string{"    0:   1   0   1\n", "    5:   0   2   0\n"} {
		if !strings.Contains(got, want) {
			t.Fatalf("timeline = %q, want a line %q", got, want)
		}
	}
	var none *loginTimeline
	none.begin()
	none.add("ok", time.Now())
	if none.String() != "" {
		t.Fatal("a nil timeline printed something")
	}
}
