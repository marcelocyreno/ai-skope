package chat

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/ai-skope/aiss/internal/config"
	"github.com/ai-skope/aiss/internal/runtime"
	"github.com/ai-skope/aiss/internal/store"
)

// maxImages is how many pictures one message may carry.
const maxImages = 4

// maxThumb caps the preview kept with the message. The panel draws it a few
// dozen pixels high, so anything near this is not a preview.
const maxThumb = 64 << 10

// imageExts is every format the agents all read, by sniffed type. SVG is
// absent on purpose: it is a document, not a picture.
var imageExts = map[string]string{
	"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif",
}

// imageName is the only shape a stored picture's name takes. A name comes back
// from the panel when a message is retried, and it must not be a path.
var imageName = regexp.MustCompile(`^[a-z2-7]+\.(png|jpg|webp|gif)$`)

// storeImages writes the message's pasted pictures to the chat's own
// directory and returns the items as they should be persisted — a name and a
// thumbnail, never the bytes — along with where each picture now is.
//
// This is a write into the server's data directory, not a read from the
// user's folders, so it does not pass through files.Guard. What stands in for
// it: the type is sniffed rather than believed, the name is ours, and the
// directory holds this one chat's pictures and nothing else.
func storeImages(chatID string, items []store.ContextItem, limit int64) ([]store.ContextItem, []string, error) {
	out := append([]store.ContextItem{}, items...)
	var paths []string
	for i := range out {
		it := &out[i]
		if it.Type != store.ContextImage {
			// Only an image has bytes to carry; do not store stray ones.
			it.Data, it.Image, it.Thumb = "", "", ""
			continue
		}
		if len(paths) == maxImages {
			return nil, nil, fmt.Errorf("a message can carry %d images at most", maxImages)
		}
		if len(it.Thumb) > maxThumb || !strings.HasPrefix(it.Thumb, "data:image/") {
			it.Thumb = ""
		}
		it.Path = ""
		// The question says [Image 2]; this is what it is titled in the prompt.
		it.Title = fmt.Sprintf("Image %d", len(paths)+1)
		dir := attachmentsDir(chatID)

		if it.Data == "" {
			// Retrying: the picture is already here from the first attempt.
			if !imageName.MatchString(it.Image) {
				return nil, nil, errors.New("the image could not be read")
			}
			p := filepath.Join(dir, it.Image)
			if _, err := os.Stat(p); err != nil {
				return nil, nil, errors.New("that image is no longer stored — paste it again")
			}
			paths = append(paths, p)
			continue
		}

		raw, err := base64.StdEncoding.DecodeString(it.Data)
		it.Data = ""
		if err != nil {
			return nil, nil, errors.New("the image could not be read")
		}
		if limit > 0 && int64(len(raw)) > limit {
			return nil, nil, fmt.Errorf("the image is larger than %d KB", limit>>10)
		}
		ext, ok := imageExts[http.DetectContentType(raw)]
		if !ok {
			return nil, nil, errors.New("only PNG, JPEG, WebP and GIF images can be attached")
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, nil, err
		}
		it.Image = store.NewID() + ext
		p := filepath.Join(dir, it.Image)
		if err := os.WriteFile(p, raw, 0o600); err != nil {
			return nil, nil, err
		}
		paths = append(paths, p)
	}
	return out, paths, nil
}

func attachmentsDir(chatID string) string { return filepath.Join(config.AttachmentsDir(), chatID) }

func hasImages(items []store.ContextItem) bool {
	for _, it := range items {
		if it.Type == store.ContextImage {
			return true
		}
	}
	return false
}

// withImagePaths is the items as the packer sees them: an agent that opens
// pictures itself is told where they are, one that is handed them is not.
func withImagePaths(items []store.ContextItem, paths []string, how runtime.ImageInput) []store.ContextItem {
	if how != runtime.ImagesByPath {
		return items
	}
	out := append([]store.ContextItem{}, items...)
	n := 0
	for i := range out {
		if out[i].Type == store.ContextImage && n < len(paths) {
			out[i].Path = paths[n]
			n++
		}
	}
	return out
}

// SweepAttachments removes the pictures of chats that no longer exist. A chat
// that is only soft-deleted still has its row, so Undo gets its images back.
func SweepAttachments(db *store.DB) {
	entries, err := os.ReadDir(config.AttachmentsDir())
	if err != nil {
		return // nothing was ever pasted
	}
	for _, e := range entries {
		if _, err := db.Chat(e.Name()); !errors.Is(err, store.ErrNotFound) {
			continue
		}
		if err := os.RemoveAll(attachmentsDir(e.Name())); err != nil {
			slog.Warn("could not remove a purged chat's images", "err", err)
		}
	}
}
