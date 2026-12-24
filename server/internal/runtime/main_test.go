package runtime

import (
	"os"
	"testing"
)

// Without this a registry under test finds whatever agents this machine has
// installed and starts each of them, so a run is slower and its result depends
// on the machine. The fakes are shell scripts and need nothing more.
func TestMain(m *testing.M) {
	os.Setenv("PATH", "/usr/bin:/bin")
	os.Exit(m.Run())
}
