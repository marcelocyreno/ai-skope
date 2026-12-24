package runtime

import (
	"bytes"
	"context"
	"encoding/json"
	"sync"
	"time"
)

// resolveTTL is how long an answer stands while the agent's version does not
// change. An alias mostly moves with a release, but the provider can move it
// too, and a server may run for weeks.
const resolveTTL = 24 * time.Hour

type resolved struct {
	key   string
	at    time.Time
	names map[string]string
}

// resolveAliases returns what each of a spec's models stands for, asking the
// agent at most once per version and day: detection runs every few minutes,
// and this starts a process per model.
func (r *Registry) resolveAliases(ctx context.Context, s Spec, path, version string) map[string]string {
	key := path + "\x00" + version
	r.mu.RLock()
	had, ok := r.resolved[s.ID]
	r.mu.RUnlock()
	if ok && had.key == key && time.Since(had.at) < resolveTTL {
		return had.names
	}

	// The environment a turn gets, since a provider setting there can point an
	// alias at another model.
	env := append(BaseEnv(r.cfg.PassthroughEnv), r.providers.Env(s.ID)...)
	answers := make([]string, len(s.Models))
	var wg sync.WaitGroup
	for i, m := range s.Models {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if out, err := probeCommand(ctx, path, s.ResolveArgs(m.Name), r.cfg.ProbeTimeout.D(), env); err == nil {
				answers[i] = s.ParseResolved(out)
			}
		}()
	}
	wg.Wait()

	names := map[string]string{}
	for i, m := range s.Models {
		if answers[i] != "" {
			names[m.Name] = answers[i]
		}
	}
	// One that did not answer is asked again at the next detection. What it
	// said before still beats the bare alias until then.
	if len(names) < len(s.Models) {
		if ok && had.key == key {
			for k, v := range had.names {
				if names[k] == "" {
					names[k] = v
				}
			}
		}
		return names
	}
	r.mu.Lock()
	r.resolved[s.ID] = resolved{key: key, at: time.Now(), names: names}
	r.mu.Unlock()
	return names
}

// parseInitModel reads the model Claude Code names in its first line.
func parseInitModel(out []byte) string {
	for _, line := range bytes.Split(out, []byte("\n")) {
		var ev struct {
			Type    string `json:"type"`
			Subtype string `json:"subtype"`
			Model   string `json:"model"`
		}
		if json.Unmarshal(line, &ev) == nil && ev.Type == "system" && ev.Subtype == "init" {
			return ev.Model
		}
	}
	return ""
}

// Label is how a selection is recorded on an answer: by the model that gave
// it. An alias would name a different one once it moves on.
func (r *Registry) Label(sel Selection) string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if name := r.infos[sel.Runtime].Resolved[sel.Model]; name != "" {
		sel.Model = name
	}
	return sel.Label()
}
