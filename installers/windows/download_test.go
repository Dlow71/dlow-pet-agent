package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestVerifiedDownload(t *testing.T) {
	data := []byte("Waven offline installer fixture")
	hash := fmt.Sprintf("%x", sha256.Sum256(data))
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			w.Write(data)
		case "/short":
			w.Write(data[1:])
		case "/corrupt":
			w.Write(append(data[1:], '!'))
		case "/large":
			w.(http.Flusher).Flush()
			w.Write(append(data, '!'))
		case "/redirect":
			http.Redirect(w, r, "/ok", 302)
		case "/downgrade":
			http.Redirect(w, r, "http://127.0.0.1/unsafe", 302)
		default:
			http.Error(w, "no", 404)
		}
	}))
	defer server.Close()
	for _, name := range []string{"ok", "redirect", "short", "corrupt", "large", "downgrade", "missing", "cancel"} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "setup.exe")
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if name == "cancel" {
				cancel()
			}
			err := download(ctx, server.Client().Transport, server.URL+"/"+name, path, hash, int64(len(data)), func(int64) {})
			if name == "ok" || name == "redirect" {
				b, e := os.ReadFile(path)
				if err != nil || e != nil || string(b) != string(data) {
					t.Fatal("valid payload rejected")
				}
			} else if _, e := os.Stat(path); err == nil || !os.IsNotExist(e) {
				t.Fatal("invalid payload retained")
			}
		})
	}
}
