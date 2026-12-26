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

func TestInstallerArguments(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{nil, ""},
		{[]string{"--probe", "two words"}, `--probe "two words"`},
		{[]string{"/S", "/currentuser", `/D=D:\Waven Apps\Waven`}, `/S /currentuser /D=D:\Waven Apps\Waven`},
		{[]string{"/allusers", `/D=D:\Program`, `Files\Waven`}, `/allusers /D=D:\Program Files\Waven`},
	} {
		got, err := installerArguments(tc.args)
		if err != nil || got != tc.want {
			t.Fatalf("args=%q: got %q, err=%v", tc.args, got, err)
		}
	}
	for _, args := range [][]string{{"/D="}, {`/D=C:\`}, {`/D=relative`}, {`/D=C:\Waven`, "/S"}} {
		if _, err := installerArguments(args); err == nil {
			t.Errorf("unexpected valid path: %q", args)
		}
	}
}
