$ErrorActionPreference='Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable Windows runner required' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TestButton {
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(long position);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint action, int x, int y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint procId);
  public static bool Click(int x,int y,int id) {
      IntPtr hwnd = WindowFromPoint((long)(uint)x | ((long)y<<32));
      uint pid;
      GetWindowThreadProcessId(hwnd,out pid);
      if (id != pid || !SetCursorPos(x,y)) return false;
      mouse_event(2,0,0,0,UIntPtr.Zero);
      mouse_event(4,0,0,0,UIntPtr.Zero);
      return true;
  }
}
'@
$proc=Start-Process -FilePath './test-ui/node_modules/electron/dist/electron.exe' -ArgumentList 'test-ui/check.cjs' -PassThru
$desktop=[System.Windows.Automation.AutomationElement]::RootElement
$condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$proc.Id)
foreach($button in 'Deny','允许本次任务'){
  $label=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$button)
  $limit=[DateTime]::UtcNow.AddSeconds(26)
  $clicked=$false
  while (!$clicked -and [DateTime]::UtcNow -lt $limit) {
    if ($proc.HasExited) { throw 'Dialog test process ended unexpectedly' }
    Start-Sleep -Milliseconds 300
    foreach ($root in $desktop.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)){
      $target=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$label)
      if ($null -ne $target) {
        $box = $target.Current.BoundingRectangle
        Write-Host "Target: $($target.Current.ClassName) $($target.Current.ControlType.ProgrammaticName) $box"
        if ($box.IsEmpty -or $box.Width -le 0) { continue }
        $x = [int]($box.Left + $box.Width/2)
        $y = [int]($box.Top + $box.Height/2)
        if (![TestButton]::Click($x,$y,$proc.Id)) { continue }
        Write-Host "Native dialog button pressed in isolated test: $button"
        $clicked=$true
        break
      }
    }
  }
  if (!$clicked) { throw "Native button was not found: $button" }
}
if (!$proc.WaitForExit(20000) -or $proc.ExitCode -ne 0) { throw 'Dialog test failed' }
if ((Get-Content decisions.txt) -join ',' -ne '1: false,2: true,3: false') { throw 'Incorrect decisions' }
Write-Host 'Native English rejection, Chinese confirmation and timed cancellation passed'
