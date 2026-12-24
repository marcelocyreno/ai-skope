package chat

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/ai-skope/aiss/internal/config"
	"github.com/ai-skope/aiss/internal/files"
	"github.com/ai-skope/aiss/internal/runtime"
	"github.com/ai-skope/aiss/internal/status"
	"github.com/ai-skope/aiss/internal/store"
)

// Service runs turns and keeps the transcript.
type Service struct {
	db       *store.DB
	cfg      config.Config
	guard    *files.Guard
	runtimes *runtime.Registry
	bus      *status.Bus

	mu     sync.Mutex
	active map[string]context.CancelFunc
}

// NewService builds the chat service.
func NewService(db *store.DB, cfg config.Config, guard *files.Guard, rt *runtime.Registry, bus *status.Bus) *Service {
	return &Service{db: db, cfg: cfg, guard: guard, runtimes: rt, bus: bus,
		active: map[string]context.CancelFunc{}}
}

// PageRef is the page the question is about.
type PageRef struct {
	URL     string `json:"url"`
	Title   string `json:"title"`
	Favicon string `json:"favicon"`
	Text    string `json:"text"` // sent only when the user allows page content
}

// SendRequest is one message to answer.
type SendRequest struct {
	Text    string              `json:"text"`
	Page    *PageRef            `json:"page"`
	Context []store.ContextItem `json:"context"`
	Model   *runtime.Selection  `json:"model"`

	// Conciseness is how long the answer should be, 1–5 with 4 neutral. It
	// rides on the message rather than on Selection because it is about the
	// answer, not about who writes it — and for the same reason it is not
	// remembered on the chat: the panel carries it, message by message.
	Conciseness int `json:"conciseness"`
}

// Stream event names, mirrored by the SSE endpoint and the extension's UI.
const (
	EvTurnStart = "turn.start"
	EvTool      = "tool"
	EvTextDelta = "text.delta"
	EvTextDone  = "text.done"
	EvUsage     = "usage"
	EvError     = "error"
	EvTurnEnd   = "turn.end"
)

// Event is one step of a turn as the extension sees it.
type Event struct {
	Event     string            `json:"event"`
	MessageID string            `json:"messageId,omitempty"`
	Text      string            `json:"text,omitempty"`
	Tool      *store.ToolRecord `json:"tool,omitempty"`
	Usage     *store.Usage      `json:"usage,omitempty"`
	Code      string            `json:"code,omitempty"`
	Message   string            `json:"message,omitempty"`
	Retryable bool              `json:"retryable,omitempty"`
	Model     string            `json:"model,omitempty"`
}

// ErrBusy is returned when a chat already has a turn running.
var ErrBusy = errors.New("this chat is already answering")

// Send persists the user's message, starts the turn, and returns the stream.
// The returned channel is closed when the turn ends.
func (s *Service) Send(ctx context.Context, chatID string, req SendRequest) (<-chan Event, error) {
	if strings.TrimSpace(req.Text) == "" {
		return nil, fmt.Errorf("the message is empty")
	}
	chat, err := s.db.Chat(chatID)
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	if _, running := s.active[chatID]; running {
		s.mu.Unlock()
		return nil, ErrBusy
	}
	s.mu.Unlock()

	sel := s.resolveSelection(ctx, chat, req)
	if sel.Runtime == "" {
		return nil, fmt.Errorf("no runtime is available — install one, or switch to API keys")
	}
	spec, _ := s.runtimes.Spec(sel.Runtime)
	if hasImages(req.Context) && spec.Images == runtime.ImagesNone {
		return nil, fmt.Errorf("%s cannot be given an image — switch model, or remove it", sel.Runtime)
	}
	items, images, err := storeImages(chatID, req.Context, s.cfg.MaxFileBytes)
	if err != nil {
		return nil, err
	}
	earlier, err := s.db.Messages(chatID)
	if err != nil {
		return nil, err
	}
	// A session belongs to the runtime that started it. Handing Claude Code's
	// to pi either fails the turn or quietly starts an empty one, so a switch
	// drops it and the conversation is carried over in the prompt.
	if chat.Runtime != "" && chat.Runtime != sel.Runtime {
		chat.AgentSession, chat.SessionDir = "", ""
	}

	// Remember the page and the model on the chat, and title it from the
	// first thing the user asked.
	if req.Page != nil {
		chat.URL, chat.PageTitle, chat.Favicon = req.Page.URL, req.Page.Title, req.Page.Favicon
		chat.Host = hostOf(req.Page.URL)
	}
	if chat.Title == "" {
		chat.Title = titleFrom(req.Text)
	}
	chat.Runtime, chat.Provider, chat.Model, chat.Effort = sel.Runtime, sel.Provider, sel.Model, sel.Effort
	if err := s.db.UpdateChat(chat); err != nil {
		return nil, err
	}

	if _, err := s.db.AddMessage(store.Message{
		ChatID: chatID, Role: "user", Text: req.Text, Context: items,
	}); err != nil {
		return nil, err
	}

	// The page is named whenever one is known, even when its text was not
	// shared: the URL and title are what the tab already shows, and without
	// them the model cannot even say which page it is being asked about. A
	// page that is itself a file inside an allowed folder is the strongest
	// hint of all about where to look, so it is resolved here.
	var pageItem *store.ContextItem
	var pageFile string
	if req.Page != nil && (req.Page.URL != "" || req.Page.Text != "") {
		pageFile = s.localPage(req.Page.URL)
		pageItem = &store.ContextItem{
			Type: store.ContextPage, URL: req.Page.URL, Title: req.Page.Title, Text: req.Page.Text,
			Path: pageFile,
		}
	}

	// Where the agent runs: the project holding what the user aimed at, an
	// attached file first, else the page itself when it is a local file.
	attached := attachedPaths(req.Context)
	workDir, err := s.guard.WorkDirFor(append(append([]string{}, attached...), pageFile))
	if err != nil {
		// With no allowed folder the agent still needs somewhere to run, and
		// it must not be anywhere it could read from.
		workDir = scratchDir()
	}
	roots := s.guard.RootPaths()
	folders, _ := s.guard.Roots()

	// Follow-ups run where the session began, whatever they attach: the agents
	// look sessions up by directory. Once that directory is off the allow-list
	// the session goes with it.
	resume := spec.Resumes && chat.AgentSession != ""
	if resume && chat.SessionDir != "" {
		if s.mayRunIn(chat.SessionDir, len(roots) > 0) {
			workDir = chat.SessionDir
		} else {
			resume = false
		}
	}
	session := ""
	if resume {
		session, earlier = chat.AgentSession, nil
	}

	// What the index thinks the question is about, beyond what was attached.
	exclude := append(append([]string{}, attached...), pageFile)
	for _, p := range attached {
		if real, _, err := s.guard.Resolve(p); err == nil {
			exclude = append(exclude, real)
		}
	}
	limit := maxHints
	if !spec.ReadsFiles {
		limit = maxInlineHints
	}
	pageTitle := ""
	if req.Page != nil {
		pageTitle = req.Page.Title
	}
	hits := suggest(s.db, req.Text, pageTitle, exclude, limit)

	packed := Pack(s.guard, Input{
		Question: req.Text, Page: pageItem, Items: withImagePaths(items, images, spec.Images), Budget: s.cfg.MaxContextBytes,
		Folders: folders, WorkDir: workDir, Hits: hits, InlineHits: !spec.ReadsFiles,
		Conciseness: req.Conciseness, Earlier: earlier,
	})
	for _, p := range packed.FilePaths {
		_ = s.db.TouchRecentFile(p)
	}

	turnCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	s.mu.Lock()
	s.active[chatID] = cancel
	s.mu.Unlock()

	release := func() {
		s.mu.Lock()
		delete(s.active, chatID)
		s.mu.Unlock()
		cancel()
	}

	dirs := addDirs(roots, workDir)
	if d := attachmentsDir(chatID); spec.Images == runtime.ImagesByPath {
		// This chat's pictures and no other's, and only once there are some.
		if _, err := os.Stat(d); err == nil {
			dirs = append(dirs, d)
		}
	}
	turn, err := s.runtimes.Start(turnCtx, sel.Runtime, runtime.TurnRequest{
		Prompt:    packed.Prompt,
		Model:     sel.Model,
		Provider:  sel.Provider,
		Effort:    sel.Effort,
		SessionID: session,
		WorkDir:   workDir,
		AddDirs:   dirs,
		Images:    images,
		Timeout:   s.cfg.TurnTimeout.D(),
	})
	if err != nil {
		release()
		// Record the failure in the transcript so the user sees why.
		_, _ = s.db.AddMessage(store.Message{
			ChatID: chatID, Role: "assistant", Error: err.Error(), Model: s.runtimes.Label(sel),
		})
		return nil, err
	}

	out := make(chan Event, 64)
	go s.pump(chat, sel, session, workDir, turn, out, release)
	return out, nil
}

// pump forwards the runtime's events, accumulating the assistant message so it
// can be persisted when the turn ends.
func (s *Service) pump(chat store.Chat, sel runtime.Selection, resumed, workDir string,
	turn runtime.Turn, out chan<- Event, release func()) {

	defer close(out)
	defer release()

	msg := store.Message{
		ID: store.NewID(), ChatID: chat.ID, Role: "assistant",
		Model: s.runtimes.Label(sel), CreatedAt: store.Now(),
	}
	var text strings.Builder
	started := time.Now()

	// An agent can report its answer three ways in the same turn: token-level
	// deltas, whole message blocks, and one final copy of everything. Taking
	// all three would print the answer three times, so the most granular
	// source wins and the rest are ignored.
	sawDelta, sawChunk := false, false

	send := func(ev Event) {
		ev.MessageID = msg.ID
		select {
		case out <- ev:
		case <-time.After(5 * time.Second):
			// The client vanished; the transcript is still persisted below.
		}
	}

	send(Event{Event: EvTurnStart, Model: s.runtimes.Label(sel)})

	for ev := range turn.Events() {
		switch ev.Kind {
		case runtime.EventSession:
			if ev.SessionID != "" && (ev.SessionID != chat.AgentSession || chat.SessionDir != workDir) {
				chat.AgentSession, chat.SessionDir = ev.SessionID, workDir
				_ = s.db.SetChatAgentSession(chat.ID, ev.SessionID, workDir)
			}
		case runtime.EventText:
			sawDelta = true
			text.WriteString(ev.Text)
			send(Event{Event: EvTextDelta, Text: ev.Text})

		case runtime.EventTextChunk:
			if sawDelta {
				continue // the deltas already carried this
			}
			sawChunk = true
			text.WriteString(ev.Text)
			send(Event{Event: EvTextDelta, Text: ev.Text})

		case runtime.EventTextFull:
			if sawDelta || sawChunk {
				continue // this is the whole answer repeated at the end
			}
			text.WriteString(ev.Text)
			send(Event{Event: EvTextDelta, Text: ev.Text})
		case runtime.EventTool:
			if ev.Tool != nil {
				msg.Tools = store.AppendTool(msg.Tools, *ev.Tool)
				send(Event{Event: EvTool, Tool: ev.Tool})
			}
		case runtime.EventUsage:
			if ev.Usage != nil {
				if msg.Usage == nil {
					msg.Usage = &store.Usage{}
				}
				if ev.Usage.InputTokens > 0 {
					msg.Usage.InputTokens = ev.Usage.InputTokens
				}
				if ev.Usage.OutputTokens > 0 {
					msg.Usage.OutputTokens = ev.Usage.OutputTokens
				}
				if ev.Usage.MS > 0 {
					msg.Usage.MS = ev.Usage.MS
				}
			}
		case runtime.EventError:
			msg.Error = ev.Err
			send(Event{Event: EvError, Code: "runtime_error", Message: ev.Err, Retryable: ev.Retryable})
		}
	}

	msg.Text = strings.TrimSpace(text.String())
	store.SettleTools(msg.Tools)
	if msg.Usage == nil {
		msg.Usage = &store.Usage{}
	}
	if msg.Usage.MS == 0 {
		msg.Usage.MS = time.Since(started).Milliseconds()
	}
	if msg.Text == "" && msg.Error == "" {
		msg.Error = "The runtime finished without producing an answer."
	}
	if _, err := s.db.AddMessage(msg); err != nil {
		send(Event{Event: EvError, Code: "store_error", Message: err.Error()})
	}
	// Agents expire their own sessions, and one that is gone fails every turn
	// that asks for it. A resumed turn that ended with nothing but an error
	// lets go of it, so a retry starts afresh with the transcript instead.
	if resumed != "" && msg.Text == "" && msg.Error != "" && msg.Error != runtime.Cancelled {
		_ = s.db.SetChatAgentSession(chat.ID, "", "")
	}

	send(Event{Event: EvTextDone, Text: msg.Text})
	send(Event{Event: EvUsage, Usage: msg.Usage})
	send(Event{Event: EvTurnEnd})
}

// Cancel stops the turn running on a chat, if any.
func (s *Service) Cancel(chatID string) bool {
	s.mu.Lock()
	cancel, ok := s.active[chatID]
	s.mu.Unlock()
	if !ok {
		return false
	}
	cancel()
	return true
}

// Running reports whether a chat has a turn in flight.
func (s *Service) Running(chatID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.active[chatID]
	return ok
}

// resolveSelection picks the runtime and model for this turn: what the request
// asked for, else what the chat used last, else the stored default.
func (s *Service) resolveSelection(ctx context.Context, chat store.Chat, req SendRequest) runtime.Selection {
	if req.Model != nil && req.Model.Runtime != "" {
		return *req.Model
	}
	if chat.Runtime != "" {
		return runtime.Selection{Runtime: chat.Runtime, Provider: chat.Provider, Model: chat.Model, Effort: chat.Effort}
	}
	return s.runtimes.Default(ctx)
}

// mayRunIn reports whether a session's directory is still somewhere an agent
// may run: inside the allow-list, or the scratch directory while there is no
// allow-list. A folder allowed since then is worth leaving scratch for.
func (s *Service) mayRunIn(dir string, haveFolders bool) bool {
	if !haveFolders {
		return dir == scratchDir()
	}
	_, _, err := s.guard.Resolve(dir)
	return err == nil
}

// localPage returns the path behind a file:// page URL when it lies inside an
// allowed folder, and "" for any other page.
func (s *Service) localPage(rawURL string) string {
	if !strings.HasPrefix(rawURL, "file:") {
		return ""
	}
	real, _, err := s.guard.ResolveFileURL(rawURL)
	if err != nil {
		return ""
	}
	return real
}

// attachedPaths lists the files the user attached, as sent.
func attachedPaths(items []store.ContextItem) []string {
	var out []string
	for _, it := range items {
		if it.Type == store.ContextFile && it.Path != "" {
			out = append(out, it.Path)
		}
	}
	return out
}

// addDirs is every allowed folder other than the working directory itself,
// for agents that take the directories they may read on the command line.
func addDirs(roots []string, workDir string) []string {
	var out []string
	for _, r := range roots {
		if r != workDir {
			out = append(out, r)
		}
	}
	return out
}

// scratchDir is an empty directory of the server's own for an agent to run
// in when no folder is allowed: never somewhere with anything to read.
func scratchDir() string {
	d := config.ScratchDir()
	if err := os.MkdirAll(d, 0o700); err != nil {
		return os.TempDir()
	}
	return d
}

// titleFrom turns the first message into a chat title.
func titleFrom(text string) string {
	t := strings.TrimSpace(strings.ReplaceAll(text, "\n", " "))
	if len([]rune(t)) <= 60 {
		return t
	}
	r := []rune(t)
	return strings.TrimSpace(string(r[:57])) + "…"
}

func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if u.Scheme == "file" {
		return "local file"
	}
	return u.Host
}
