package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

// Set by the release builder. This bootstrapper never changes the updater feed.
var address, digest, length, version string
var user32 = syscall.NewLazyDLL("user32.dll")
var box = user32.NewProc("MessageBoxW")
var create = user32.NewProc("CreateWindowExW")
var destroy = user32.NewProc("DestroyWindow")
var peek = user32.NewProc("PeekMessageW")
var dispatch = user32.NewProc("DispatchMessageW")
var translate = user32.NewProc("TranslateMessage")
var setText = user32.NewProc("SetWindowTextW")
var exists = user32.NewProc("IsWindow")
var metrics = user32.NewProc("GetSystemMetrics")
var chinese bool

func tr(en, zh string) string {
	if chinese {
		return zh
	}
	return en
}
func wide(s string) *uint16 { return syscall.StringToUTF16Ptr(s) }
func message(s string, flags uintptr) uintptr {
	result, _, _ := box.Call(0, uintptr(unsafe.Pointer(wide(s))), uintptr(unsafe.Pointer(wide("Waven "+version))), flags)
	return result
}
func fetch(path string, size int64) error {
	x, _, _ := metrics.Call(0)
	y, _, _ := metrics.Call(1)
	// A standard captioned, closable window. Pump messages on the UI thread
	// while Go downloads from the pinned release in the background.
	w, _, _ := create.Call(0, uintptr(unsafe.Pointer(wide("STATIC"))), uintptr(unsafe.Pointer(wide("Waven"))),
		0x10CA0001, (x-460)/2, (y-110)/2, 460, 110, 0, 0, 0, 0)
	if w == 0 {
		return invalid
	}
	defer destroy.Call(w)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var bytes atomic.Int64
	done := make(chan error, 1)
	go func() { done <- download(ctx, nil, address, path, digest, size, func(n int64) { bytes.Store(n) }) }()
	var msg [64]byte
	for {
		for {
			next, _, _ := peek.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1)
			if next == 0 {
				break
			}
			translate.Call(uintptr(unsafe.Pointer(&msg)))
			dispatch.Call(uintptr(unsafe.Pointer(&msg)))
		}
		if ok, _, _ := exists.Call(w); ok == 0 {
			cancel()
			<-done
			return context.Canceled
		}
		n := bytes.Load()
		label := fmt.Sprintf(tr("Downloading Waven   %d%%   ·   %.1f / %.1f MB", "正在下载 Waven   %d%%   ·   %.1f / %.1f MB"), n*100/size, float64(n)/1e6, float64(size)/1e6)
		if n == size {
			label = tr("Verifying Waven…", "正在校验 Waven…")
		}
		setText.Call(w, uintptr(unsafe.Pointer(wide(label))))
		select {
		case err := <-done:
			return err
		case <-time.After(100 * time.Millisecond):
		}
	}
}
func main() {
	runtime.LockOSThread()
	lang, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GetUserDefaultUILanguage").Call()
	chinese = lang&0x3ff == 4
	size, err := strconv.ParseInt(length, 10, 64)
	if err != nil || size <= 0 || digest == "" || address == "" {
		message(tr("This build has no release attached. Use the full offline installer.", "此构建未绑定发行包，请使用完整离线安装包。"), 16)
		return
	}
	if message(fmt.Sprintf(tr("Download %.1f MB and verify SHA-256? The setup wizard will let you choose a folder. Close the download window to cancel.", "下载 %.1f MB 并校验 SHA-256？随后可在安装向导中选择目录。关闭下载窗口可取消。"), float64(size)/1e6), 65) != 1 {
		return
	}
	for {
		err := install(size)
		if err == nil || err == context.Canceled {
			return
		}
		if message(tr("Download, verification or setup failed. Retry, or cancel and use the full offline installer.", "下载、校验或安装失败。请重试，或取消后使用完整离线安装包。"), 21) != 4 {
			return
		}
	}
}
func install(size int64) error {
	dir, err := os.MkdirTemp("", "WavenSetup-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "WavenSetup.exe")
	if err = fetch(path, size); err != nil {
		return err
	}
	// Keep the existing interactive NSIS flow, including per-user directory
	// selection, update registration and uninstall behavior.
	cmd := exec.Command(path)
	cmd.Dir = dir
	return cmd.Run()
}
