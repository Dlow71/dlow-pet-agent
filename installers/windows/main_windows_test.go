package main

import (
	"runtime"
	"testing"
)

func TestNativeDownloadProgress(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	window, err := newDownloadWindow()
	if err != nil {
		t.Fatal(err)
	}
	defer destroy.Call(window.parent)
	if visible, _, _ := user32.NewProc("IsWindowVisible").Call(window.bar); visible == 0 {
		t.Fatal("hidden progress control")
	}
	const size int64 = 363597119
	for _, want := range []int64{0, 27, 70, 100} {
		window.update((size*want+99)/100, size)
		// PBM_GETPOS checks the native control, independently of the label.
		if got, _, _ := send.Call(window.bar, 0x408, 0, 0); got != uintptr(want) {
			t.Fatalf("want %d%%, got %d%%", want, got)
		}
	}
}
