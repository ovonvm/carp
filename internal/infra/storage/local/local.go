// Package local manages one local storage policy root. New content is stored
// directly under the visible tree (files/ and system/) using its real file
// name. Bytes are streamed to .carp/tmp first and renamed into place, so a
// crash never leaves a half-written visible file.
//
// The legacy content-addressed methods (Put/Open/Remove/Path/PublishPath) are
// kept for the old blobs table and its migrations/tests. New application code
// must use the path-based methods below; it never addresses content by hash.
package local

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// Store is an object store rooted at one directory.
type Store struct {
	root string
}

// New opens (and creates when missing) a store at root.
func New(root string) (*Store, error) {
	if root == "" {
		return nil, errors.New("local: storage root is empty")
	}
	s := &Store{root: root}
	for _, dir := range []string{s.objectsDir(), s.tmpDir()} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("local: create %s: %w", dir, err)
		}
	}
	return s, nil
}

func (s *Store) objectsDir() string { return filepath.Join(s.root, "objects") }
func (s *Store) tmpDir() string     { return filepath.Join(s.root, ".carp", "tmp") }

// Root returns the configured storage root (absolute path).
func (s *Store) Root() string { return s.root }

// TempDir is the directory for in-flight files. Callers must place partial
// data here (never under objects/) so CleanTemp can always reclaim it.
func (s *Store) TempDir() string { return s.tmpDir() }

// CleanRelative validates a slash-separated path relative to the policy root.
// It rejects absolute paths, traversal, empty paths and NUL/backslash bytes.
func CleanRelative(rel string) (string, error) {
	if rel == "" || strings.ContainsRune(rel, 0) || strings.Contains(rel, `\`) {
		return "", fmt.Errorf("local: invalid relative path %q", rel)
	}
	if path.IsAbs(rel) {
		return "", fmt.Errorf("local: absolute path %q", rel)
	}
	clean := path.Clean(rel)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", fmt.Errorf("local: path escapes the policy root: %q", rel)
	}
	return clean, nil
}

// Abs validates rel and returns its absolute path inside the root. Existing
// path components are checked with Lstat so a symlink cannot redirect a read
// or write outside the policy root.
func (s *Store) Abs(rel string) (string, error) {
	clean, err := CleanRelative(rel)
	if err != nil {
		return "", err
	}
	abs := filepath.Join(s.root, filepath.FromSlash(clean))
	check, err := filepath.Rel(s.root, abs)
	if err != nil || check == ".." || strings.HasPrefix(check, ".."+string(filepath.Separator)) || filepath.IsAbs(check) {
		return "", fmt.Errorf("local: path escapes the policy root: %q", rel)
	}
	cur := s.root
	parts := strings.Split(clean, "/")
	for i, part := range parts {
		cur = filepath.Join(cur, filepath.FromSlash(part))
		info, err := os.Lstat(cur)
		if errors.Is(err, fs.ErrNotExist) {
			break
		}
		if err != nil {
			return "", fmt.Errorf("local: inspect %s: %w", cur, err)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return "", fmt.Errorf("local: refusing to follow symlink %q", rel)
		}
		if i < len(parts)-1 && !info.IsDir() {
			return "", fmt.Errorf("local: %q is not a directory", part)
		}
	}
	return abs, nil
}

// OpenPath opens a visible file for reading.
func (s *Store) OpenPath(rel string) (*os.File, error) {
	p, err := s.Abs(rel)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, fmt.Errorf("local: open %s: %w", rel, err)
	}
	return f, nil
}

// StatPath stats a visible path without following a final symlink.
func (s *Store) StatPath(rel string) (os.FileInfo, error) {
	p, err := s.Abs(rel)
	if err != nil {
		return nil, err
	}
	return os.Lstat(p)
}

// ReadDir lists a directory below the root.
func (s *Store) ReadDir(rel string) ([]os.DirEntry, error) {
	p, err := s.Abs(rel)
	if err != nil {
		return nil, err
	}
	return os.ReadDir(p)
}

// EnsureDir creates a directory (and parents) below the root.
func (s *Store) EnsureDir(rel string) error {
	p, err := s.Abs(rel)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(p, 0o755); err != nil {
		return fmt.Errorf("local: create directory %s: %w", rel, err)
	}
	return nil
}

// WriteFromTemp atomically installs tmpPath at the visible path rel. An
// existing file is replaced; a fresh upload still asks the database first, so
// normal writes never overwrite an active sibling.
func (s *Store) WriteFromTemp(tmpPath, rel string) error {
	dst, err := s.Abs(rel)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("local: create parent of %s: %w", rel, err)
	}
	if info, err := os.Lstat(dst); err == nil {
		if info.IsDir() {
			return fmt.Errorf("local: %s is a directory", rel)
		}
		// os.Rename cannot replace a file on Windows. Move the old file aside
		// first and restore it if installing the new file fails.
		backup := dst + ".carp-replace"
		_ = os.Remove(backup)
		if err := os.Rename(dst, backup); err != nil {
			return fmt.Errorf("local: stage replacement %s: %w", rel, err)
		}
		if err := os.Rename(tmpPath, dst); err != nil {
			_ = os.Rename(backup, dst)
			return fmt.Errorf("local: replace %s: %w", rel, err)
		}
		_ = os.Remove(backup)
		return nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("local: stat %s: %w", rel, err)
	}
	if err := os.Rename(tmpPath, dst); err != nil {
		return fmt.Errorf("local: install %s: %w", rel, err)
	}
	return nil
}

// MovePath renames a file or directory below the root. The destination must
// not exist.
func (s *Store) MovePath(oldRel, newRel string) error {
	oldAbs, err := s.Abs(oldRel)
	if err != nil {
		return err
	}
	newAbs, err := s.Abs(newRel)
	if err != nil {
		return err
	}
	if _, err := os.Lstat(newAbs); err == nil {
		return fmt.Errorf("local: destination exists: %s", newRel)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("local: stat destination %s: %w", newRel, err)
	}
	if err := os.MkdirAll(filepath.Dir(newAbs), 0o755); err != nil {
		return fmt.Errorf("local: create destination parent: %w", err)
	}
	if err := os.Rename(oldAbs, newAbs); err != nil {
		return fmt.Errorf("local: move %s -> %s: %w", oldRel, newRel, err)
	}
	return nil
}

// RemovePath deletes one file or an empty directory. Missing paths are fine.
func (s *Store) RemovePath(rel string) error {
	p, err := s.Abs(rel)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("local: remove %s: %w", rel, err)
	}
	return nil
}

// RemoveTree deletes a file or directory recursively. Missing paths are fine.
func (s *Store) RemoveTree(rel string) error {
	p, err := s.Abs(rel)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(p); err != nil {
		return fmt.Errorf("local: remove tree %s: %w", rel, err)
	}
	return nil
}

// Exists reports whether rel currently exists (without following symlinks).
func (s *Store) Exists(rel string) (bool, error) {
	_, err := s.StatPath(rel)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return false, err
}

// CopyFile duplicates one visible file into a new visible path. The source is
// streamed through .carp/tmp and the copy keeps the source's modification time,
// so the synchronizer can tell an unchanged copy from a later external edit.
// The destination must not already exist.
func (s *Store) CopyFile(srcRel, dstRel string, mtime time.Time) error {
	exists, err := s.Exists(dstRel)
	if err != nil {
		return err
	}
	if exists {
		return fmt.Errorf("local: destination exists: %s", dstRel)
	}
	srcAbs, err := s.Abs(srcRel)
	if err != nil {
		return err
	}
	in, err := os.Open(srcAbs)
	if err != nil {
		return fmt.Errorf("local: open copy source %s: %w", srcRel, err)
	}
	defer in.Close()
	if mtime.IsZero() {
		if info, statErr := in.Stat(); statErr == nil {
			mtime = info.ModTime()
		}
	}
	tmp, err := os.CreateTemp(s.tmpDir(), "copy-")
	if err != nil {
		return fmt.Errorf("local: create copy temp: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	if _, err := io.Copy(tmp, in); err != nil {
		cleanup()
		return fmt.Errorf("local: copy %s: %w", srcRel, err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return fmt.Errorf("local: finish copy %s: %w", srcRel, err)
	}
	if !mtime.IsZero() {
		_ = os.Chtimes(tmpName, mtime, mtime)
	}
	if err := s.WriteFromTemp(tmpName, dstRel); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

// PublishPath moves a completed temp file to its content-addressed home. The
// caller must already know the sha256. When the object exists the temp file is
// removed instead (dedup wins).
func (s *Store) PublishPath(tmpPath, sha256Hex string) error {
	dst, err := s.Path(sha256Hex)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("local: create object shard: %w", err)
	}
	if _, err := os.Stat(dst); err == nil {
		if err := os.Remove(tmpPath); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("local: remove duplicate temp: %w", err)
		}
		return nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("local: stat object: %w", err)
	}
	if err := os.Rename(tmpPath, dst); err != nil {
		return fmt.Errorf("local: publish object: %w", err)
	}
	return nil
}

// Probe verifies the store is writable by round tripping a tiny file. The
// server calls it at startup so a read only or full volume fails fast with a
// clear message instead of failing the first upload in M1.
func (s *Store) Probe(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f, err := os.CreateTemp(s.tmpDir(), "probe-*")
	if err != nil {
		return fmt.Errorf("local: storage root is not writable: %w", err)
	}
	name := f.Name()
	defer os.Remove(name)
	if _, err := f.WriteString("carp probe"); err != nil {
		f.Close()
		return fmt.Errorf("local: storage root is not writable: %w", err)
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return fmt.Errorf("local: storage root is not writable: %w", err)
	}
	return f.Close()
}

// Put streams r into the store and returns the sha256 hex of its content plus
// the byte count. Existing content is kept as is: dedup is inherent to the
// address, so a second upload of the same bytes costs no disk space.
func (s *Store) Put(ctx context.Context, r io.Reader) (sha256Hex string, size int64, err error) {
	if err := ctx.Err(); err != nil {
		return "", 0, err
	}
	tmp, err := os.CreateTemp(s.tmpDir(), "put-*")
	if err != nil {
		return "", 0, fmt.Errorf("local: create temp object: %w", err)
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // no-op after a successful rename

	h := sha256.New()
	cw := &countingWriter{w: tmp}
	if _, err := io.Copy(io.MultiWriter(cw, h), r); err != nil {
		tmp.Close()
		return "", 0, fmt.Errorf("local: write object: %w", err)
	}
	if err := ctx.Err(); err != nil {
		tmp.Close()
		return "", 0, err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return "", 0, fmt.Errorf("local: sync object: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return "", 0, fmt.Errorf("local: close object: %w", err)
	}

	sum := hex.EncodeToString(h.Sum(nil))
	final, err := s.Path(sum)
	if err != nil {
		return "", 0, err
	}
	if _, statErr := os.Stat(final); statErr == nil {
		return sum, cw.n, nil // already stored by someone else
	}
	if err := os.MkdirAll(filepath.Dir(final), 0o755); err != nil {
		return "", 0, fmt.Errorf("local: create object shard: %w", err)
	}
	if err := os.Rename(tmpName, final); err != nil {
		return "", 0, fmt.Errorf("local: publish object: %w", err)
	}
	return sum, cw.n, nil
}

// Open returns the stored object for a sha256 hash.
func (s *Store) Open(sha256Hex string) (io.ReadCloser, error) {
	p, err := s.Path(sha256Hex)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(p)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("local: object %s: %w", sha256Hex, fs.ErrNotExist)
		}
		return nil, fmt.Errorf("local: open object %s: %w", sha256Hex, err)
	}
	return f, nil
}

// OpenFile is Open for callers that need Seek (HTTP range serving).
func (s *Store) OpenFile(sha256Hex string) (*os.File, error) {
	p, err := s.Path(sha256Hex)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(p)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("local: object %s: %w", sha256Hex, fs.ErrNotExist)
		}
		return nil, fmt.Errorf("local: open object %s: %w", sha256Hex, err)
	}
	return f, nil
}

// Remove deletes one object. Missing objects are not an error so retries are
// idempotent.
func (s *Store) Remove(sha256Hex string) error {
	p, err := s.Path(sha256Hex)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("local: remove object %s: %w", sha256Hex, err)
	}
	return nil
}

// Path maps a hash to its absolute file path after validating the hash shape.
func (s *Store) Path(sha256Hex string) (string, error) {
	if !validSHA256(sha256Hex) {
		return "", fmt.Errorf("local: invalid sha256 %q", sha256Hex)
	}
	return filepath.Join(s.objectsDir(), sha256Hex[0:2], sha256Hex[2:4], sha256Hex), nil
}

func validSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// countingWriter counts the bytes written through it.
type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

// CleanTemp removes leftover in-progress uploads. Called on boot; safe because
// no upload can be in flight before the server listens.
func (s *Store) CleanTemp() (int, error) {
	entries, err := os.ReadDir(s.tmpDir())
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return 0, nil
		}
		return 0, fmt.Errorf("local: list temp dir: %w", err)
	}
	removed := 0
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(name, "put-") && !strings.HasPrefix(name, "probe-") &&
			!strings.HasPrefix(name, "up-") && !strings.HasPrefix(name, "merge-") &&
			!strings.HasPrefix(name, "dl-") {
			continue
		}
		if err := os.Remove(filepath.Join(s.tmpDir(), name)); err == nil {
			removed++
		}
	}
	return removed, nil
}
