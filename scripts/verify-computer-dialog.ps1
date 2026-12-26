$ErrorActionPreference='Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable Windows runner required' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TestButton {
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint procId);
  public static bool Click(IntPtr hwnd,int id) {
      uint pid;
      GetWindowThreadProcessId(hwnd,out pid);
      return id==pid && PostMessage(hwnd,0xF5,IntPtr.Zero,IntPtr.Zero);
  }
}
'@
$proc=Start-Process -FilePath './test-ui/node_modules/electron/dist/electron.exe' -ArgumentList 'test-ui/check.cjs' -PassThru
$desktop=[System.Windows.Automation.AutomationElement]::RootElement
$condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$proc.Id)
foreach($button in 'Deny','允许本次任务'){
  $label=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$button)
  $label=[System.Windows.Automation.AndCondition]::new($label,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button))
  $limit=[DateTime]::UtcNow.AddSeconds(26)
  $clicked=$false
  while (!$clicked -and [DateTime]::UtcNow -lt $limit) {
    if ($proc.HasExited) { throw 'Dialog test process ended unexpectedly' }
    Start-Sleep -Milliseconds 300
    foreach ($root in $desktop.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)){
      $target=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$label)
      if ($null -ne $target) {
        $hwnd = $target.Current.NativeWindowHandle
        if ($hwnd -ne 0) {
          if (![TestButton]::Click([IntPtr]$hwnd,$proc.Id)) { throw 'Button must belong to the test process' }
        } else {
          $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        }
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
