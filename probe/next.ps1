$ErrorActionPreference="Stop"
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class SetupWindow {
    delegate bool EnumProc(IntPtr window, IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr arg);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int max);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint msg, UIntPtr size, StringBuilder text, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr hwnd, IntPtr last, string name, string caption);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
    public static int Progress(IntPtr hwnd) {
        IntPtr bar = FindWindowEx(hwnd, IntPtr.Zero, "msctls_progress32", null);
        if (bar == IntPtr.Zero || !IsWindowVisible(bar)) return -1;
        return (int)SendMessage(bar,0x408,IntPtr.Zero,IntPtr.Zero);
    }
    public static IntPtr Dialog(int process) {
        IntPtr result = IntPtr.Zero;
        EnumWindows((hwnd,arg) => {
            uint id;
            GetWindowThreadProcessId(hwnd, out id);
            if (id != process || !IsWindowVisible(hwnd) || !IsWindowEnabled(hwnd)) return true;
            var name = new StringBuilder(128);
            GetClassName(hwnd, name, 128);
            if (name.ToString() != "#32770") return true;
            result = hwnd;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    public static string Label(IntPtr dialog, int id) {
        IntPtr button = GetDlgItem(dialog, id);
        if (button == IntPtr.Zero || !IsWindowEnabled(button) || !IsWindowVisible(button)) return "";
        var text = new StringBuilder(128);
        UIntPtr count;
        SendMessageTimeout(button, 13, (UIntPtr)128, text, 2, 1500, out count);
        return text.ToString().Replace("&","").Trim();
    }
    public static void Click(IntPtr dialog, int id) {
        if (!PostMessage(GetDlgItem(dialog, id), 0xF5, IntPtr.Zero, IntPtr.Zero))
            throw new Exception("Cannot click setup button");
    }
}
'@

do {
  Start-Sleep -Milliseconds 400
  $proc=Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$env:LOCALAPPDATA\dlowapi-desktop-updater\pending\*.exe" } | Select-Object -First 1
} until ($proc)
$handle=$proc.Handle
if ((Get-FileHash $proc.Path).Hash -ne $env:WAVEN_VERIFY_SHA) {throw 'Unknown package'}
$last=''
for ($i=0;$i -lt 540;$i++) {
  Start-Sleep -Milliseconds 500
  if ($proc.HasExited) {
    Write-Host "Wizard exited $($proc.ExitCode)"
    exit $proc.ExitCode
  }
  $win=[SetupWindow]::Dialog($proc.Id)
  $label=[SetupWindow]::Label($win,1)
  if (($i % 10) -eq 0) {
    $proc.Refresh()
    if ($win -and ($i % 30) -eq 0) {
      Add-Type -AssemblyName UIAutomationClient
      $root=[System.Windows.Automation.AutomationElement]::FromHandle($win)
      $items=$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
      Write-Host "Controls: $(($items | ForEach-Object {$_.Current.Name}) -join ' ')"
    }
    Write-Host "Dialog $win $($proc.MainWindowTitle) [$label] Waven $((Get-Process Waven -ErrorAction SilentlyContinue).Count)"
  }
  if (!$label -or ($label -eq $last -and $i-$prev -lt 8)) {continue}
  Write-Host "Update wizard: $label"
  if ($label -notmatch '^(Next\s*>?|Install|Finish|Close)$') {throw 'Unknown button'}
  [SetupWindow]::Click($win,1)
  $last=$label
  $prev=$i
}
throw 'Installer still running'
