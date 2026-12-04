param(
  [Parameter(Mandatory=$true)][int]$TargetProcessId,
  [Parameter(Mandatory=$true)][string]$SourcePath,
  [Parameter(Mandatory=$true)][string]$OutputPath
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class DlowWindowIcon {
  private delegate bool EnumProc(IntPtr hwnd, IntPtr param);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr param);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr hwnd, StringBuilder title, int length);
  public static IntPtr Find(uint pid) {
    IntPtr result = IntPtr.Zero;
    EnumWindows((hwnd, param) => {
      uint owner; GetWindowThreadProcessId(hwnd, out owner);
      var title = new StringBuilder(256); GetWindowTextW(hwnd, title, title.Capacity);
      if (owner == pid && (title.ToString().StartsWith("Waven") || title.ToString().StartsWith("DLOWAPI"))) { result = hwnd; return false; }
      return true;
    }, IntPtr.Zero);
    return result;
  }
  [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", EntryPoint="GetClassLongPtrW")] public static extern IntPtr GetClassLongPtr(IntPtr hwnd, int index);
}
'@
$windowHandle = [DlowWindowIcon]::Find($TargetProcessId)
$deadline = [DateTime]::UtcNow.AddSeconds(6)
while ($windowHandle -eq [IntPtr]::Zero -and [DateTime]::UtcNow -lt $deadline) {
  Start-Sleep -Milliseconds 100
  $windowHandle = [DlowWindowIcon]::Find($TargetProcessId)
}
if ($windowHandle -eq [IntPtr]::Zero) { throw 'Application has no native window' }
$iconHandle = [DlowWindowIcon]::SendMessageW($windowHandle, 0x7f, [IntPtr]1, [IntPtr]0)
if ($iconHandle -eq [IntPtr]::Zero) { $iconHandle = [DlowWindowIcon]::GetClassLongPtr($windowHandle, -14) }
if ($iconHandle -eq [IntPtr]::Zero) { throw 'Window has no native application icon' }
$actual = [System.Drawing.Icon]::FromHandle($iconHandle).ToBitmap()
$reference = [System.Drawing.Image]::FromFile($SourcePath)
$expected = [System.Drawing.Bitmap]::new($actual.Width, $actual.Height)
$graphics = [System.Drawing.Graphics]::FromImage($expected)
try {
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.DrawImage($reference, 0, 0, $actual.Width, $actual.Height)
  $difference = 0.0
  for ($y=0; $y -lt $actual.Height; $y++) {
    for ($x=0; $x -lt $actual.Width; $x++) {
      $a = $actual.GetPixel($x,$y); $b = $expected.GetPixel($x,$y)
      # Premultiplied pixels ignore invisible RGB values around the transparent logo.
      $difference += [Math]::Abs($a.R*$a.A/255.0-$b.R*$b.A/255.0) + [Math]::Abs($a.G*$a.A/255.0-$b.G*$b.A/255.0) + [Math]::Abs($a.B*$a.A/255.0-$b.B*$b.A/255.0) + [Math]::Abs($a.A-$b.A)
    }
  }
  $meanError = $difference / ($actual.Width*$actual.Height*4)
  $actual.Save($OutputPath, [System.Drawing.Imaging.ImageFormat]::Png)
  if ($meanError -gt 20) { throw "Native window icon differs from brand resource: mean pixel error=$meanError" }
  Write-Output "Native Windows icon matches brand resource; mean pixel error=$meanError"
} finally {
  $actual.Dispose(); $graphics.Dispose(); $expected.Dispose(); $reference.Dispose()
}
