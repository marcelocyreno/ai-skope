package runtime

import (
	"strings"

	"github.com/ai-skope/aiss/internal/store"
)

// Spec declares how to drive one agent: how to ask it for its version, how to
// build the argument list for a turn, and how to read its output.
//
// Keeping this declarative means adapting to a new release of an agent is a
// change to a few fields, not to the process machinery. What has actually been
// verified, and against which version, is recorded in docs/runtimes/COMPAT.md.
type Spec struct {
	ID             string
	Name           string
	Group          string // UI grouping; pi/omp/opencode share the provider registry
	Bin            string
	VersionArgs    []string
	EffortLevels   []string
	UsesProvider   bool          // models come from the provider registry
	Models         []store.Model // static catalogue for agents with fixed models
	PromptViaStdin bool          // never put a prompt on argv: it shows up in ps
	// ReadsFiles says the agent can open files in its working directory
	// itself. The prompt then points it at relevant files by path; an agent
	// without file tools gets their content inlined instead.
	ReadsFiles bool

	// Images is how this agent is handed a picture, if it can be.
	Images ImageInput
	// Resumes says the agent can continue one of its own sessions. One that
	// cannot is given the conversation so far in the prompt instead.
	Resumes bool

	// ListModelsArgs asks the agent which models it can reach, and ParseModels
	// reads the answer. An agent carrying its own credentials knows models the
	// server holds no key for, so without this a user who never added a
	// provider sees an empty switcher for it.
	ListModelsArgs []string
	ParseModels    func(out []byte) []DiscoveredModel

	// ResolveArgs asks which model an alias stands for today, without spending
	// a turn on it, and ParseResolved reads the answer. "opus" says nothing
	// about the version that will reply, and a name written here would be
	// wrong the day the next one ships.
	ResolveArgs   func(alias string) []string
	ParseResolved func(out []byte) string

	// Args builds the command line for one turn.
	Args func(req TurnRequest) []string
	// Parse overrides the tolerant parser for agents needing special handling.
	Parse func(line []byte) []Event
}

// ImageInput is how an agent takes a picture alongside the prompt.
type ImageInput int

const (
	// ImagesNone: there is no known way, so the turn is refused up front
	// rather than answered by a model that never saw the picture.
	ImagesNone ImageInput = iota
	// ImagesByPath: the prompt names the file and the agent opens it itself.
	ImagesByPath
	// ImagesAttached: Args puts the file on the command line.
	ImagesAttached
)

func (s Spec) parse(line []byte) []Event {
	if s.Parse != nil {
		return s.Parse(line)
	}
	return parseLine(line)
}

// effortFlag maps the UI's effort level onto an agent flag value.
func effortFlag(effort string) string { return strings.ToLower(strings.TrimSpace(effort)) }

// Specs is every runtime the server knows how to drive.
var Specs = []Spec{
	{
		ID: "claude-code", Name: "Claude Code", Bin: "claude",
		VersionArgs: []string{"--version"},
		// Verified against Claude Code 2.1.357: --effort takes these five
		// levels, and --model takes an alias for the latest model of a family
		// (or a full model name). Aliases keep working as new models ship.
		EffortLevels: []string{"low", "medium", "high", "xhigh", "max"},
		Resumes:      true,
		// Read opens pictures as well as text, so naming the file is enough.
		Images:         ImagesByPath,
		PromptViaStdin: true,
		ReadsFiles:     true,
		Models: []store.Model{
			{Name: "opus", Ctx: 1000000, Images: store.ImagesYes},
			{Name: "sonnet", Ctx: 1000000, Images: store.ImagesYes},
			{Name: "haiku", Ctx: 1000000, Images: store.ImagesYes},
		},
		// /cost is answered by the CLI itself: it reports no turns and no
		// usage, and the init line ahead of it names the resolved model.
		ResolveArgs: func(alias string) []string {
			return []string{
				"-p", "/cost", "--model", alias, "--output-format", "stream-json", "--verbose",
				"--restricted", "--strict-mcp-config", "--tools", "", "--permission-prompts", "none",
				"--no-session-persistence",
			}
		},
		ParseResolved: parseInitModel,
		Args: func(req TurnRequest) []string {
			// -p is print (non-interactive) mode; stream-json needs --verbose,
			// and --include-partial-messages turns the answer into token-level
			// deltas rather than one block at the end.
			//
			// Read-only is a tool set, not plan mode. Plan mode makes the
			// agent draft a plan and wait for approval instead of answering.
			// Instead the agent gets only Read, Grep and Glob, --restricted
			// confines them to the working directory plus the --add-dir
			// folders (every allowed folder), --permission-prompts none
			// denies anything that would otherwise wait on a prompt, and
			// --strict-mcp-config keeps the user's own MCP servers (mail,
			// drive, browsers) out of a turn the server started.
			a := []string{
				"-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
				"--restricted", "--strict-mcp-config", "--tools", "Read,Grep,Glob",
				"--permission-prompts", "none",
			}
			for _, d := range req.AddDirs {
				a = append(a, "--add-dir", d)
			}
			if req.Model != "" {
				a = append(a, "--model", req.Model)
			}
			if req.SessionID != "" {
				a = append(a, "--resume", req.SessionID)
			}
			if req.Effort != "" {
				a = append(a, "--effort", effortFlag(req.Effort))
			}
			return a
		},
	},
	{
		ID: "codex", Name: "Codex", Bin: "codex",
		VersionArgs: []string{"--version"},
		// Verified against codex-cli 0.152.1. On a ChatGPT account the model
		// list is fixed by the plan — gpt-5.5 was the only one accepted here,
		// and the cheap lever is model_reasoning_effort rather than a smaller
		// model. An API-key account offers more, so this is a starting list,
		// not a limit: any name the CLI accepts can be selected.
		EffortLevels:   []string{"low", "medium", "high"},
		Resumes:        true,
		Images:         ImagesAttached,
		PromptViaStdin: true,
		ReadsFiles:     true,
		Models: []store.Model{
			{Name: "gpt-5.5", Ctx: 400000, Images: store.ImagesYes},
			{Name: "gpt-5.5-codex", Ctx: 400000, Images: store.ImagesYes},
			{Name: "gpt-5.2-codex", Ctx: 400000, Images: store.ImagesYes},
		},
		Args: func(req TurnRequest) []string {
			a := []string{"exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check"}
			if req.SessionID != "" {
				a = []string{"exec", "resume", req.SessionID, "--json", "--sandbox", "read-only", "--skip-git-repo-check"}
			}
			if req.Model != "" {
				a = append(a, "--model", req.Model)
			}
			if req.Effort != "" {
				a = append(a, "-c", "model_reasoning_effort="+effortFlag(req.Effort))
			}
			// --image takes a list, so the = form is what stops it swallowing
			// the "-" that says the prompt is on stdin.
			for _, img := range req.Images {
				a = append(a, "--image="+img)
			}
			a = append(a, "-")
			return a
		},
	},
	{
		ID: "opencode", Name: "opencode", Group: "agents", Bin: "opencode",
		VersionArgs: []string{"--version"},
		// Verified against opencode 2.2.7: `run --format json` emits raw
		// events, and the reasoning effort is a suffix on the model,
		// provider/model#variant. 1.x took it as --variant; 2.x refuses that
		// flag outright, which failed every turn that had an effort set.
		EffortLevels:   []string{"minimal", "low", "medium", "high", "max"},
		UsesProvider:   true,
		Resumes:        true,
		Images:         ImagesAttached,
		PromptViaStdin: true,
		ReadsFiles:     true,
		// `models` prints one bare "provider/model" per line — the same
		// selector --model takes.
		ListModelsArgs: []string{"models"},
		ParseModels:    parseOpencodeModels,
		Args: func(req TurnRequest) []string {
			a := []string{"run", "--format", "json"}
			if m := qualifiedModel(req); m != "" {
				if req.Effort != "" {
					m += "#" + effortFlag(req.Effort)
				}
				a = append(a, "--model", m)
			}
			if req.SessionID != "" {
				a = append(a, "--session", req.SessionID)
			}
			for _, img := range req.Images {
				a = append(a, "--file", img)
			}
			return a
		},
	},
	{
		ID: "pi", Name: "pi", Group: "agents", Bin: "pi",
		VersionArgs: []string{"--version"},
		// Verified against pi 0.84.3: -p is non-interactive, --mode json emits
		// the event stream, and --thinking is its effort control. The tool
		// allowlist keeps it read-only.
		EffortLevels:   []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"},
		UsesProvider:   true,
		Resumes:        true,
		Images:         ImagesAttached,
		PromptViaStdin: true,
		ReadsFiles:     true,
		// pi has no machine-readable listing — --json is accepted and ignored
		// — so this reads its aligned table.
		ListModelsArgs: []string{"--list-models"},
		ParseModels:    parsePiModels,
		Args: func(req TurnRequest) []string {
			a := []string{"-p", "--mode", "json", "--tools", "read,grep,find,ls"}
			if m := qualifiedModel(req); m != "" {
				a = append(a, "--model", m)
			}
			if req.SessionID != "" {
				a = append(a, "--session-id", req.SessionID)
			}
			if req.Effort != "" {
				a = append(a, "--thinking", effortFlag(req.Effort))
			}
			return append(a, atFiles(req.Images)...)
		},
	},
	{
		ID: "omp", Name: "omp", Group: "agents", Bin: "omp",
		VersionArgs: []string{"--version"},
		// Verified against omp 19.1.0. It shares pi's flags, except that a
		// session is continued with --resume rather than --session-id.
		EffortLevels:   []string{"off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"},
		UsesProvider:   true,
		Resumes:        true,
		Images:         ImagesAttached,
		PromptViaStdin: true,
		ListModelsArgs: []string{"models", "--json"},
		ParseModels:    parseOmpModels,
		Args: func(req TurnRequest) []string {
			// --no-tools rather than an allowlist: omp's tool names depend on
			// which extensions are installed (the same binary listed a
			// different set on two consecutive runs), and naming one it does
			// not have is a hard error. No tools is always valid and always
			// read-only; the context the pane attaches is inlined in the
			// prompt, and so are the index's best matches for the question,
			// since ReadsFiles is off.
			a := []string{"-p", "--mode", "json", "--no-tools"}
			if m := qualifiedModel(req); m != "" {
				a = append(a, "--model", m)
			}
			if req.SessionID != "" {
				a = append(a, "--resume", req.SessionID)
			}
			if req.Effort != "" {
				a = append(a, "--thinking", effortFlag(req.Effort))
			}
			return append(a, atFiles(req.Images)...)
		},
	},
}

// atFiles renders attachments the way pi and omp take them: @path.
func atFiles(paths []string) []string {
	out := make([]string, 0, len(paths))
	for _, p := range paths {
		out = append(out, "@"+p)
	}
	return out
}

// qualifiedModel renders "provider/model" for the agents that address models
// that way, and plain "model" otherwise.
func qualifiedModel(req TurnRequest) string {
	if req.Provider != "" && req.Model != "" {
		return req.Provider + "/" + req.Model
	}
	return req.Model
}

// customSpec builds a spec for a user-supplied command. The command must read
// the prompt on stdin and emit either JSON lines or plain text.
func customSpec(id, command string) Spec {
	fields := strings.Fields(command)
	bin := ""
	var rest []string
	if len(fields) > 0 {
		bin = fields[0]
		rest = fields[1:]
	}
	return Spec{
		ID: id, Name: id, Bin: bin, VersionArgs: []string{"--version"},
		PromptViaStdin: true, UsesProvider: true,
		Args: func(req TurnRequest) []string {
			a := append([]string{}, rest...)
			if req.Model != "" {
				a = append(a, "--model", qualifiedModel(req))
			}
			return a
		},
	}
}

// SpecByID returns a built-in spec.
func SpecByID(id string) (Spec, bool) {
	for _, s := range Specs {
		if s.ID == id {
			return s, true
		}
	}
	return Spec{}, false
}
