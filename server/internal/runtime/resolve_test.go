package runtime

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ai-skope/aiss/internal/config"
	"github.com/ai-skope/aiss/internal/provider"
	"github.com/ai-skope/aiss/internal/status"
	"github.com/ai-skope/aiss/internal/store"
)

// "opus" says nothing about which Opus answers, so the agent is asked, and
// asked once: detection repeats every few minutes and this is a process per
// model.
func TestAliasesAreResolvedByTheAgent(t *testing.T) {
	dir := t.TempDir()
	calls := filepath.Join(dir, "calls")
	bin := filepath.Join(dir, "claude")
	script := `#!/bin/sh
case "$1" in --version) echo "2.1.357 (Claude Code)"; exit ;; esac
echo "$4" >> "` + calls + `"
[ "$4" = haiku ] && exit 1
echo '{"type":"system","subtype":"init","session_id":"s","model":"claude-'"$4"'-5-6"}'
echo '{"type":"result","num_turns":0}'
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	db, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	cfg := config.Default()
	cfg.ProbeTimeout = config.Duration(5 * time.Second)
	cfg.RuntimeCommands = map[string]string{"claude-code": bin}
	reg := NewRegistry(db, cfg, provider.NewRegistry(db, nil), status.NewBus())
	ctx := context.Background()

	got := map[string]string{}
	for _, o := range reg.Models(ctx) {
		if o.Runtime == "claude-code" {
			got[o.Model] = o.Resolved
		}
	}
	// The one that failed is still offered, by its alias.
	if got["opus"] != "claude-opus-5-6" || got["sonnet"] != "claude-sonnet-5-6" || got["haiku"] != "" || len(got) != 3 {
		t.Fatalf("resolved: %v", got)
	}
	// An answer is recorded under the model that gave it; the turn still
	// asks for the alias.
	if l := reg.Label(Selection{Runtime: "claude-code", Model: "opus"}); l != "claude-opus-5-6" {
		t.Errorf("label: %q", l)
	}
	if l := reg.Label(Selection{Runtime: "claude-code", Model: "haiku"}); l != "haiku" {
		t.Errorf("unresolved label: %q", l)
	}

	// An incomplete answer is asked for again; a complete one is kept.
	if err := os.WriteFile(bin, []byte(strings.Replace(script, "[ \"$4\" = haiku ] && exit 1\n", "", 1)), 0o755); err != nil {
		t.Fatal(err)
	}
	reg.Detect(ctx)
	before, _ := os.ReadFile(calls)
	reg.Detect(ctx)
	after, _ := os.ReadFile(calls)
	if strings.Count(string(before), "\n") != 6 || string(after) != string(before) {
		t.Errorf("asked %d times, then %d", strings.Count(string(before), "\n"), strings.Count(string(after), "\n"))
	}
	if l := reg.Label(Selection{Runtime: "claude-code", Model: "haiku"}); l != "claude-haiku-5-6" {
		t.Errorf("label once resolved: %q", l)
	}
}
