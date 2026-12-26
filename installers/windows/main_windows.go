package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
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
var initControls = syscall.NewLazyDLL("comctl32.dll").NewProc("InitCommonControlsEx")
var clientRect = user32.NewProc("GetClientRect")
var send = user32.NewProc("SendMessageW")
var chinese bool

const (
	diskFull      = syscall.Errno(112) // ERROR_DISK_FULL
	progressClass = 0x20               // ICC_PROGRESS_CLASS
	setRange      = 0x406              // PBM_SETRANGE32
	setPosition   = 0x402              // PBM_SETPOS
)

type downloadWindow struct{ parent, bar uintptr }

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
func newDownloadWindow() (downloadWindow, error) {
	// Register the Win32 progress class on the same thread that pumps messages.
	controls := [2]uint32{8, progressClass}
	if ok, _, _ := initControls.Call(uintptr(unsafe.Pointer(&controls))); ok == 0 {
		return downloadWindow{}, invalid
	}
	x, _, _ := metrics.Call(0)
	y, _, _ := metrics.Call(1)
	// A standard captioned, closable window. Pump messages on the UI thread
	// while Go downloads from the pinned release in the background.
	w, _, _ := create.Call(0, uintptr(unsafe.Pointer(wide("STATIC"))), uintptr(unsafe.Pointer(wide("Waven"))),
		0x12CA0001, (x-460)/2, (y-120)/2, 460, 120, 0, 0, 0, 0)
	if w == 0 {
		return downloadWindow{}, invalid
	}
	var rect [4]int32
	if ok, _, _ := clientRect.Call(w, uintptr(unsafe.Pointer(&rect))); ok == 0 || rect[2] < 80 {
		destroy.Call(w)
		return downloadWindow{}, invalid
	}
	// WS_CHILD | WS_VISIBLE. WS_CLIPCHILDREN on the parent keeps text
	// repaints from erasing the native bar.
	bar, _, _ := create.Call(0, uintptr(unsafe.Pointer(wide("msctls_progress32"))), 0,
		0x50000000, 20, 34, uintptr(rect[2]-40), 18, w, 0, 0, 0)
	if bar == 0 {
		destroy.Call(w)
		return downloadWindow{}, invalid
	}
	send.Call(bar, setRange, 0, 100)
	return downloadWindow{w, bar}, nil
}
func (w downloadWindow) update(n, size int64) {
	percent := n * 100 / size
	label := fmt.Sprintf(tr("Downloading Waven   %d%%   ·   %.1f / %.1f MB", "正在下载 Waven   %d%%   ·   %.1f / %.1f MB"), percent, float64(n)/1e6, float64(size)/1e6)
	if n == size {
		label = tr("Verifying Waven…", "正在校验 Waven…")
	}
	setText.Call(w.parent, uintptr(unsafe.Pointer(wide(label))))
	send.Call(w.bar, setPosition, uintptr(percent), 0)
}
func fetch(path string, size int64) error {
	w, err := newDownloadWindow()
	if err != nil {
		return err
	}
	defer destroy.Call(w.parent)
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
		if ok, _, _ := exists.Call(w.parent); ok == 0 {
			cancel()
			<-done
			return context.Canceled
		}
		w.update(bytes.Load(), size)
		select {
		case err := <-done:
			return err
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// NSIS consumes the rest of the raw command line after /D=. Keep it
// unquoted, even with spaces, and escape every other argument normally.
// The child executable always comes from the verified temporary file.
func installerArguments(args []string) (string, error) {
	var parts []string
	for i, arg := range args {
		if strings.HasPrefix(arg, "/D=") || strings.HasPrefix(arg, "/d=") {
			// With an unquoted directory, Windows can split the path into
			// several arguments. Do not fold trailing switches into the path.
			for _, word := range args[i+1:] {
				if strings.HasPrefix(word, "/") || strings.HasPrefix(word, "--") {
					return "", invalid
				}
			}
			dest := strings.Join(args[i:], " ")[3:]
			if !filepath.IsAbs(dest) || strings.ContainsAny(dest, "\"\r\n\t") || filepath.Dir(filepath.Clean(dest)) == filepath.Clean(dest) {
				return "", invalid
			}
			parts = append(parts, "/D="+dest)
			break
		}
		parts = append(parts, syscall.EscapeArg(arg))
	}
	return strings.Join(parts, " "), nil
}

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	runtime.LockOSThread()
	lang, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GetUserDefaultUILanguage").Call()
	chinese = lang&0x3ff == 4
	silent := slices.Contains(args, "/S")
	size, err := strconv.ParseInt(length, 10, 64)
	if err != nil || size <= 0 || digest == "" || address == "" {
		if !silent {
			message(tr("This build has no release attached. Use the full offline installer.", "此构建未绑定发行包，请使用完整离线安装包。"), 16)
		}
		return 1
	}
	line, err := installerArguments(args)
	if err != nil {
		if !silent {
			message(tr("Use an absolute installation folder as the last argument, for example /D=D:\\Apps\\Waven.", "请在命令末尾指定完整安装目录，例如 /D=D:\\Apps\\Waven。"), 16)
		}
		return 87
	}
	if !silent && message(fmt.Sprintf(tr("Download %.1f MB and verify SHA-256? Allow about 4 GB of free space for temporary files and installation. Choose a folder in the wizard. Close the download window to cancel.", "下载 %.1f MB 并校验 SHA-256？建议为临时文件和安装预留约 4 GB 可用空间，可在向导中选择安装目录。关闭下载窗口可取消。"), float64(size)/1e6), 65) != 1 {
		return 1602
	}
	for {
		err := install(size, line, silent)
		if err == nil {
			return 0
		}
		if err == context.Canceled {
			return 1602
		}
		code := 1
		if exit, ok := err.(*exec.ExitError); ok {
			code = exit.ExitCode()
		}
		prompt := tr("Download, verification or setup failed. Retry, or cancel and use the full offline installer.", "下载、校验或安装失败。请重试，或取消后使用完整离线安装包。")
		if errors.Is(err, diskFull) {
			code = int(diskFull)
			prompt = tr("Not enough space in the temporary folder. Free space and retry.", "临时文件夹所在磁盘的空间不足，请释放空间后重试。")
		}
		if silent || message(prompt, 21) != 4 {
			return code
		}
	}
}

func install(size int64, args string, silent bool) error {
	dir, err := os.MkdirTemp("", "WavenSetup-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "WavenSetup.exe")
	var available uint64
	freeSpace := syscall.NewLazyDLL("kernel32.dll").NewProc("GetDiskFreeSpaceExW")
	if ok, _, _ := freeSpace.Call(uintptr(unsafe.Pointer(wide(dir))), uintptr(unsafe.Pointer(&available)), 0, 0); ok != 0 && available < uint64(size) {
		return diskFull
	}
	if silent {
		err = download(context.Background(), nil, address, path, digest, size, func(int64) {})
	} else {
		err = fetch(path, size)
	}
	if err != nil {
		return err
	}
	cmd := exec.Command(path)
	if args != "" {
		cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: syscall.EscapeArg(path) + " " + args}
	}
	cmd.Dir = dir
	return cmd.Run()
}
