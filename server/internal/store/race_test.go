package store

import (
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
)

// A first `aiss folders add` beside a server that is still starting: both find
// a new file, and both used to create its tables. Separate processes, because
// that is what they are, and SQLite locks differently within one.
func TestTwoProcessesCanOpenANewDatabase(t *testing.T) {
	if path := os.Getenv("AISS_TEST_OPEN"); path != "" {
		db, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if !db.HasFTS() {
			t.Fatal("no full-text index")
		}
		db.Close()
		return
	}
	for round := range 6 {
		path := filepath.Join(t.TempDir(), "aiss.db")
		var wg sync.WaitGroup
		for range 4 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				cmd := exec.Command(os.Args[0], "-test.run=^TestTwoProcessesCanOpenANewDatabase$")
				cmd.Env = append(os.Environ(), "AISS_TEST_OPEN="+path)
				if out, err := cmd.CombinedOutput(); err != nil {
					t.Errorf("round %d: %s", round, out)
				}
			}()
		}
		wg.Wait()
	}
}
