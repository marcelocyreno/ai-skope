package chat

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ai-skope/aiss/internal/config"
	"github.com/ai-skope/aiss/internal/files"
	"github.com/ai-skope/aiss/internal/provider"
	"github.com/ai-skope/aiss/internal/runtime"
	"github.com/ai-skope/aiss/internal/status"
	"github.com/ai-skope/aiss/internal/store"
)

// newAgents is a service whose Claude Code, pi and omp are all the same fake,
// one that reports how it was called. The data directory is a scratch one:
// pasted images are written there.
func newAgents(t *testing.T) (*Service, *store.DB, string) {
	t.Helper()
	t.Setenv("XDG_DATA_HOME", t.TempDir())
	db, err := store.OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AddFolder(root, store.AccessRead); err != nil {
		t.Fatal(err)
	}
	cfg := config.Default()
	cfg.RuntimeCommands = map[string]string{"custom:fake": fakeAgent(t, "argv.sh")}
	for _, id := range []string{"claude-code", "pi", "omp"} {
		cfg.RuntimeCommands[id] = fakeAgent(t, "argv.sh")
	}
	cfg.ProbeTimeout = config.Duration(5 * time.Second)
	rt := runtime.NewRegistry(db, cfg, provider.NewRegistry(db, nil), status.NewBus())
	return NewService(db, cfg, files.NewGuard(db, cfg), rt, status.NewBus()), db, root
}

func say(t *testing.T, svc *Service, chatID, rt, text string, items ...store.ContextItem) string {
	t.Helper()
	ch, err := svc.Send(context.Background(), chatID, SendRequest{
		Text: text, Context: items, Model: &runtime.Selection{Runtime: rt, Model: "m"},
	})
	if err != nil {
		t.Fatal(err)
	}
	return joinText(drain(t, ch))
}

func TestSwitchingRuntimeCarriesTheConversationNotTheSession(t *testing.T) {
	svc, db, _ := newAgents(t)
	chat, _ := db.CreateChat(store.Chat{})
	say(t, svc, chat.ID, "claude-code", "the code word is pelican")

	same := say(t, svc, chat.ID, "claude-code", "again")
	if !strings.Contains(same, "--resume sess-argv") || strings.Contains(same, "Earlier in this conversation") {
		t.Fatalf("the same runtime resumes, and is not told twice: %q", same)
	}
	other := say(t, svc, chat.ID, "omp", "and now?")
	// Only its own command line: the replayed turn quotes the one before.
	if argv, _, _ := strings.Cut(other, " prompt="); strings.Contains(argv, "--resume") {
		t.Fatalf("omp was handed Claude Code's session: %q", other)
	}
	if !strings.Contains(other, "User: the code word is pelican") {
		t.Fatalf("the conversation did not come along: %q", other)
	}
}

func TestRuntimeWithoutSessionsIsToldTheConversation(t *testing.T) {
	svc, db, _ := newAgents(t)
	chat, _ := db.CreateChat(store.Chat{})
	say(t, svc, chat.ID, "custom:fake", "the code word is pelican")
	if got := say(t, svc, chat.ID, "custom:fake", "again"); !strings.Contains(got, "User: the code word is pelican") {
		t.Fatalf("a custom command cannot resume, so it must be told: %q", got)
	}
}

// pi looks a session up by directory and starts an empty one when it is not
// there, so attaching a file from another project used to wipe its memory.
func TestFollowUpRunsWhereTheSessionBegan(t *testing.T) {
	svc, db, root := newAgents(t)
	other := filepath.Join(root, "other")
	if err := os.MkdirAll(filepath.Join(other, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(other, "a.md")
	if err := os.WriteFile(file, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	chat, _ := db.CreateChat(store.Chat{})
	say(t, svc, chat.ID, "pi", "first")
	got := say(t, svc, chat.ID, "pi", "second", store.ContextItem{Type: store.ContextFile, Path: file})
	if !strings.Contains(got, "cwd="+root+" ") || !strings.Contains(got, "--session-id sess-argv") {
		t.Fatalf("the follow-up left the session's directory: %q", got)
	}
}

func TestExpiredSessionIsDroppedSoRetryWorks(t *testing.T) {
	svc, db, root := newAgents(t)
	chat, _ := db.CreateChat(store.Chat{})
	say(t, svc, chat.ID, "claude-code", "the code word is pelican")
	if err := db.SetChatAgentSession(chat.ID, "gone", root); err != nil {
		t.Fatal(err)
	}
	if got := say(t, svc, chat.ID, "claude-code", "again"); got != "" {
		t.Fatalf("the fake should have refused the session: %q", got)
	}
	got := say(t, svc, chat.ID, "claude-code", "again")
	if strings.Contains(got, "--resume") || !strings.Contains(got, "pelican") {
		t.Fatalf("the retry should start afresh with the transcript: %q", got)
	}
}

var pngBytes = []byte("\x89PNG\r\n\x1a\n0000IHDR")

func image() store.ContextItem {
	return store.ContextItem{
		Type: store.ContextImage, Rect: []int{20, 10},
		Data:  base64.StdEncoding.EncodeToString(pngBytes),
		Thumb: "data:image/jpeg;base64,AAAA",
	}
}

func TestPastedImageReachesEachAgentItsOwnWay(t *testing.T) {
	svc, db, _ := newAgents(t)
	for rt, want := range map[string]string{"claude-code": "It is the file ", "pi": " @", "omp": " @"} {
		chat, _ := db.CreateChat(store.Chat{})
		got := say(t, svc, chat.ID, rt, "what is this?", image())
		msgs, _ := db.Messages(chat.ID)
		it := msgs[0].Context[0]
		if it.Data != "" || it.Path != "" || it.Image == "" || it.Thumb == "" {
			t.Fatalf("stored item should be a name and a thumbnail: %+v", it)
		}
		path := filepath.Join(config.AttachmentsDir(), chat.ID, it.Image)
		if b, err := os.ReadFile(path); err != nil || string(b) != string(pngBytes) {
			t.Fatalf("image on disk: %q %v", b, err)
		}
		if !strings.Contains(got, want+path) {
			t.Errorf("%s was not given the image: %q", rt, got)
		}
		if rt == "claude-code" && !strings.Contains(got, "--add-dir "+filepath.Dir(path)) {
			t.Errorf("Claude Code cannot open what it is not let into: %q", got)
		}

		// Retrying sends back the stored item, which has no bytes.
		if got := say(t, svc, chat.ID, rt, "again", it); !strings.Contains(got, path) {
			t.Errorf("%s: a retry lost the image: %q", rt, got)
		}
	}
}

func TestImagesThatAreRefused(t *testing.T) {
	svc, db, _ := newAgents(t)
	chat, _ := db.CreateChat(store.Chat{})
	b64 := base64.StdEncoding.EncodeToString
	with := func(f func(*store.ContextItem)) store.ContextItem { it := image(); f(&it); return it }
	cases := []struct {
		name, runtime string
		item          store.ContextItem
	}{
		{"a runtime with no way to take one", "custom:fake", image()},
		{"not an image", "pi", with(func(it *store.ContextItem) { it.Data = b64([]byte("<svg onload=x>")) })},
		{"not base64", "pi", with(func(it *store.ContextItem) { it.Data = "%%" })},
		{"too large", "pi", with(func(it *store.ContextItem) { it.Data = b64(append(pngBytes, make([]byte, 3<<20)...)) })},
		{"a path for a name", "pi", with(func(it *store.ContextItem) { it.Data, it.Image = "", "../../aiss.db" })},
		{"a name that is not there", "pi", with(func(it *store.ContextItem) { it.Data, it.Image = "", "abc.png" })},
	}
	for _, c := range cases {
		_, err := svc.Send(context.Background(), chat.ID, SendRequest{
			Text: "x", Context: []store.ContextItem{c.item}, Model: &runtime.Selection{Runtime: c.runtime, Model: "m"},
		})
		if err == nil {
			t.Errorf("%s: should be refused", c.name)
		}
	}
	if msgs, _ := db.Messages(chat.ID); len(msgs) != 0 {
		t.Errorf("a refused image must be refused before the turn starts: %+v", msgs)
	}
}

func TestSweepKeepsImagesUntilTheChatIsReallyGone(t *testing.T) {
	svc, db, _ := newAgents(t)
	chat, _ := db.CreateChat(store.Chat{})
	say(t, svc, chat.ID, "pi", "what is this?", image())
	dir := filepath.Join(config.AttachmentsDir(), chat.ID)

	_ = db.SoftDeleteChat(chat.ID)
	SweepAttachments(db)
	if _, err := os.Stat(dir); err != nil {
		t.Fatal("Undo must bring the images back too")
	}
	if _, err := db.PurgeChats(store.Now()+1000, 0); err != nil {
		t.Fatal(err)
	}
	SweepAttachments(db)
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("a purged chat left its images behind")
	}
}

func TestEarlierTurnsKeepTheNewestWithinTheLimit(t *testing.T) {
	msgs := []store.Message{
		{Role: "user", Text: strings.Repeat("old ", 200)},
		{Role: "assistant", Text: ""}, // failed
		{Role: "user", Text: "newest question"},
		{Role: "assistant", Text: "newest answer"},
	}
	got := renderEarlier(msgs, 100)
	if !strings.Contains(got, "User: newest question\nYou: newest answer\n") {
		t.Fatalf("newest turns, in order: %q", got)
	}
	if len(got) > 220 {
		t.Fatalf("over the limit: %d bytes", len(got))
	}
	if renderEarlier(nil, 100) != "" {
		t.Fatal("a first message has nothing earlier")
	}
}
