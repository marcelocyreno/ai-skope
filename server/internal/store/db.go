// Package store owns the SQLite database: schema migrations and typed access
// to pairings, settings, runtimes, providers, folders, the file index, chats
// and notes. Everything the user can lose lives here, in one file they can
// back up or delete.
package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"embed"
	"encoding/base32"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	_ "modernc.org/sqlite" // pure-Go driver, no cgo
)

//go:embed migrations/*.sql
var migrationFS embed.FS

// ErrNotFound is returned by lookups that match no row.
var ErrNotFound = errors.New("not found")

// DB wraps the SQLite handle.
//
// The pool is limited to a single connection: this is a local, low-traffic
// server, and one writer removes every "database is locked" class of bug.
// Long operations (indexing) are split into small transactions so they never
// hold the connection for long.
type DB struct {
	sql    *sql.DB
	hasFTS bool
	path   string
}

// Open opens (creating if needed) the database at path and migrates it.
func Open(path string) (*DB, error) {
	if dir := filepath.Dir(path); dir != "" {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
	}
	dsn := "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=synchronous(NORMAL)"
	sdb, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	sdb.SetMaxOpenConns(1)
	sdb.SetConnMaxLifetime(0)
	db := &DB{sql: sdb, path: path}
	if err := db.migrate(); err != nil {
		sdb.Close()
		return nil, err
	}
	db.initFTS()
	return db, nil
}

// OpenMemory opens a private in-memory database, used by tests.
func OpenMemory() (*DB, error) {
	sdb, err := sql.Open("sqlite", "file::memory:?_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	sdb.SetMaxOpenConns(1)
	db := &DB{sql: sdb, path: ":memory:"}
	if err := db.migrate(); err != nil {
		sdb.Close()
		return nil, err
	}
	db.initFTS()
	return db, nil
}

// SQL exposes the underlying handle for the few places that need it.
func (db *DB) SQL() *sql.DB { return db.sql }

// Path is the database file path.
func (db *DB) Path() string { return db.path }

// HasFTS reports whether full-text search is available; when false, file
// search degrades to a LIKE scan.
func (db *DB) HasFTS() bool { return db.hasFTS }

// Close closes the database.
func (db *DB) Close() error { return db.sql.Close() }

// migrate brings the schema up to date. Two processes can open a new database
// at once (the server starting, and a CLI command beside it), so each looks
// first and, only if something is missing, takes the write lock and looks
// again: whoever was second finds the work done.
func (db *DB) migrate() error {
	names, err := migrationNames()
	if err != nil {
		return err
	}
	ctx := context.Background()
	conn, err := db.connect(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()

	if todo, err := pending(ctx, conn, names); err == nil && len(todo) == 0 {
		return nil
	}
	// IMMEDIATE waits for the lock here. A plain BEGIN would let both read,
	// and fail the second at its first write.
	if _, err := conn.ExecContext(ctx, `BEGIN IMMEDIATE`); err != nil {
		return err
	}
	done, err := applyPending(ctx, conn, names)
	if err == nil {
		_, err = conn.ExecContext(ctx, `COMMIT`)
	}
	if err != nil {
		_, _ = conn.ExecContext(ctx, `ROLLBACK`)
		return err
	}
	for _, name := range done {
		slog.Info("applied migration", "name", name)
	}
	return nil
}

// connect opens the connection, which is also when a new file is switched to
// WAL. SQLite refuses that at once if another process holds the file, without
// the wait busy_timeout gives everything else, so the wait is here.
func (db *DB) connect(ctx context.Context) (*sql.Conn, error) {
	deadline := time.Now().Add(5 * time.Second)
	for {
		conn, err := db.sql.Conn(ctx)
		if err == nil || !strings.Contains(err.Error(), "SQLITE_BUSY") || time.Now().After(deadline) {
			return conn, err
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func migrationNames() ([]string, error) {
	entries, err := migrationFS.ReadDir("migrations")
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".sql") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	return names, nil
}

// pending lists the migrations not applied yet. It fails on a database that
// has never had one, which has no table to look in.
func pending(ctx context.Context, conn *sql.Conn, names []string) ([]string, error) {
	var out []string
	for _, name := range names {
		var seen string
		err := conn.QueryRowContext(ctx, `SELECT name FROM schema_migrations WHERE name = ?`, name).Scan(&seen)
		if errors.Is(err, sql.ErrNoRows) {
			out = append(out, name)
		} else if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func applyPending(ctx context.Context, conn *sql.Conn, names []string) ([]string, error) {
	if _, err := conn.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)`); err != nil {
		return nil, err
	}
	todo, err := pending(ctx, conn, names)
	if err != nil {
		return nil, err
	}
	for _, name := range todo {
		body, err := migrationFS.ReadFile("migrations/" + name)
		if err != nil {
			return nil, err
		}
		if _, err := conn.ExecContext(ctx, string(body)); err != nil {
			return nil, fmt.Errorf("migration %s: %w", name, err)
		}
		if _, err := conn.ExecContext(ctx, `INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)`, name, Now()); err != nil {
			return nil, err
		}
	}
	return todo, nil
}

// initFTS creates the full-text index. FTS5 is compiled into the driver, but
// the server stays usable without it, so a failure only disables the feature.
func (db *DB) initFTS() {
	_, err := db.sql.Exec(`CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
		path UNINDEXED, name, body, tokenize='unicode61 remove_diacritics 2'
	)`)
	if err != nil {
		slog.Warn("full-text search unavailable, falling back to substring search", "err", err)
		return
	}
	db.hasFTS = true
}

// Now is the current Unix time in milliseconds, the unit every timestamp
// column uses.
func Now() int64 { return time.Now().UnixMilli() }

var idEnc = base32.NewEncoding("abcdefghijklmnopqrstuvwxyz234567").WithPadding(base32.NoPadding)

// NewID returns a short, URL-safe, random identifier.
func NewID() string {
	var b [10]byte
	if _, err := rand.Read(b[:]); err != nil {
		// crypto/rand failing is fatal for a server that mints tokens.
		panic("store: crypto/rand unavailable: " + err.Error())
	}
	return idEnc.EncodeToString(b[:])
}
