# Exercise the patched EXE against the fixed public release. Only run on disposable Windows runners.
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$PackageHash
)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'This test installs Waven and must run on a fresh GitHub-hosted Windows runner.'
}
$base = "https://cnb.cool/dlowapi/waven/-/releases/download/v$Version"
$filename = "Waven-Setup-$Version-win-x64.exe"
$setup = Join-Path $env:RUNNER_TEMP $filename
Write-Host "Tested setup SHA-256 $((Get-FileHash $setup).Hash)"
Add-Type -AssemblyName System.Drawing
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
$bootstrap = Start-Process -FilePath $setup -PassThru
$deadline = [DateTime]::UtcNow.AddSeconds(45)
do {
    Start-Sleep -Milliseconds 300
    if ($bootstrap.HasExited) { throw 'Setup exited before confirmation' }
    $dialog = [SetupWindow]::Dialog($bootstrap.Id)
    $label = [SetupWindow]::Label($dialog, 1)
} until ($label -eq 'OK' -or [DateTime]::UtcNow -gt $deadline)
if ($label -ne 'OK' -or -not ([SetupWindow]::Label($dialog, 2))) { throw 'Download confirmation missing' }
[SetupWindow]::Click($dialog, 1)
Write-Host 'Confirmed download in Waven Setup'
$deadline = [DateTime]::UtcNow.AddMinutes(31)
$lastReport = 0
$shots = 0
$retried = $false
$wizard = $null
do {
    Start-Sleep -Seconds 1
    if ($bootstrap.HasExited) { throw 'Setup exited before launching the full installer' }
    $dialog = [SetupWindow]::Dialog($bootstrap.Id)
    if ([SetupWindow]::Label($dialog, 4)) {
        if ($retried) { throw 'Setup reported a download or verification failure twice' }
        Write-Host 'Setup reported failure. Retrying once.'
        [SetupWindow]::Click($dialog, 4)
        $retried = $true
    }
    $bootstrap.Refresh()
    $window = $bootstrap.MainWindowHandle
    if ($window -ne 0) {
        $value = [SetupWindow]::Progress($window)
        if ($shots -lt 2 -and $value -ge @(24,68)[$shots] -and $value -lt 100) {
            $image = [System.Drawing.Bitmap]::new(460,120)
            $graphics = [System.Drawing.Graphics]::FromImage($image)
            $dc = $graphics.GetHdc()
            $ok = [SetupWindow]::PrintWindow($window,$dc,0)
            $graphics.ReleaseHdc($dc)
            if (!$ok) { throw 'Could not capture setup progress' }
            $image.Save((Join-Path $PWD "progress-$value.png"),[System.Drawing.Imaging.ImageFormat]::Png)
            $graphics.Dispose()
            $image.Dispose()
            Write-Host "Captured setup progress $value%"
            $shots++
        }
    }
    $file = Get-Item "$env:TEMP\WavenSetup-*\WavenSetup.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($file -and $file.Length -ge $lastReport + 50000000) {
        Write-Host "Downloaded $($file.Length) bytes"
        $lastReport = $file.Length
    }
    $wizard = Get-Process -Name WavenSetup -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like '*\WavenSetup-*\WavenSetup.exe' } | Select-Object -First 1
} until ($wizard -or [DateTime]::UtcNow -gt $deadline)
if (!$wizard) { throw 'Installer launch timed out' }
# Retain the process handle before it exits. A late Get-Process lookup loses the exit code.
$handle = $wizard.Handle
$wizard.EnableRaisingEvents = $true
$child = Get-CimInstance Win32_Process -Filter "ProcessId=$($wizard.Id)"
if ($child.ParentProcessId -ne $bootstrap.Id -or (Get-FileHash -LiteralPath $wizard.Path).Hash -ne $PackageHash) {
    throw 'Unexpected NSIS process or file hash'
}
Write-Host "Setup launched the verified NSIS package $PackageHash"
$deadline = [DateTime]::UtcNow.AddMinutes(5)
$previous = ''
$finished = $false
do {
    Start-Sleep -Milliseconds 500
    if ($wizard.HasExited) { break }
    $dialog = [SetupWindow]::Dialog($wizard.Id)
    $label = [SetupWindow]::Label($dialog, 1)
    if (!$label -or $label -eq $previous) { continue }
    Write-Host "Wizard button: $label"
    if ($label -notmatch '^(Next\s*>?|Install|Finish|Close)$') { throw 'Unexpected wizard prompt' }
    [SetupWindow]::Click($dialog, 1)
    $previous = $label
    if ($label -in 'Finish','Close') { $finished = $true; break }
} while ([DateTime]::UtcNow -lt $deadline)
if (!$finished -or !($wizard.WaitForExit(60000))) { throw 'No Finish click or wizard timed out' }
Write-Host "Wizard exited with code [$($wizard.ExitCode)]"
if ($wizard.ExitCode -ne 0) { throw 'Wizard exit code was not zero' }
if (!($bootstrap.WaitForExit(60000))) { throw 'Bootstrap timed out after Finish' }
Write-Host "Bootstrap exited with code [$($bootstrap.ExitCode)]"
if ($bootstrap.ExitCode -ne 0) { throw 'Bootstrap exit code was not zero' }
$installed = @("$env:LOCALAPPDATA\Programs\Waven\Waven.exe", "$env:ProgramFiles\Waven\Waven.exe") |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$installed) {
    $installed = Get-Item "$env:LOCALAPPDATA\Programs\*\Waven.exe","$env:ProgramFiles\*\Waven.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
}
if (!$installed) { throw 'Missing installed Waven.exe' }
Write-Host "Installed Waven.exe file version $((Get-Item -LiteralPath $installed).VersionInfo.ProductVersion)"
if ((Get-Item -LiteralPath $installed).VersionInfo.ProductVersion -notin @($Version, "$Version.0")) {
    throw 'Installed Waven version mismatch'
}
Write-Host "Verified installed Waven $Version"
$deadline = [DateTime]::UtcNow.AddSeconds(60)
do {
    Start-Sleep -Seconds 1
    $started = Get-Process -Name Waven -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $installed -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
} until ($started -or [DateTime]::UtcNow -gt $deadline)
if (!$started) { throw 'Waven did not open a window after Finish' }
Write-Host 'Installed Waven opened its main window'
if ($shots -ne 2) { throw 'Expected two visible progress states' }
