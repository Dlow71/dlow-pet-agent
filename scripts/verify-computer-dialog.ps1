$ErrorActionPreference='Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable Windows runner required' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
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
        $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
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
