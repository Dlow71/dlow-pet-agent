package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"time"
)

var invalid = errors.New("invalid installer")

func safe(u *url.URL) bool {
	return u != nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil
}

// The installer URL, length and digest are pinned at build time. Never execute
// files from a cache or a network-provided manifest.
func download(ctx context.Context, transport http.RoundTripper, address, path, digest string, size int64, progress func(int64)) error {
	if size < 1 || size > 2<<30 || len(digest) != 64 {
		return invalid
	}
	req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil || !safe(req.URL) {
		return invalid
	}
	req.Header.Set("Accept-Encoding", "identity")
	client := http.Client{Timeout: 30 * time.Minute, Transport: transport, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 5 || !safe(r.URL) {
			return invalid
		}
		return nil
	}}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || (res.ContentLength >= 0 && res.ContentLength != size) {
		return invalid
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	verified := false
	defer func() {
		f.Close()
		if !verified {
			os.Remove(path)
		}
	}()
	reader := io.LimitReader(res.Body, size+1)
	buf := make([]byte, 128*1024)
	var n int64
	for {
		count, readErr := reader.Read(buf)
		if count > 0 {
			n += int64(count)
			if n > size {
				return invalid
			}
			if _, err = f.Write(buf[:count]); err != nil {
				return err
			}
			progress(n)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return readErr
		}
	}
	if n != size {
		return invalid
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	hash := sha256.New()
	length, err := io.Copy(hash, f)
	if err != nil || length != size || hex.EncodeToString(hash.Sum(nil)) != digest {
		return invalid
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	verified = true
	return nil
}
