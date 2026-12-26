$ErrorActionPreference = 'Stop'
$deadline=[DateTime]::UtcNow.AddMinutes(6)
$proc=$null
$seenBanner=$false
do {
  Start-Sleep -Milliseconds 400
  if (!$proc) {
    $proc=Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$env:LOCALAPPDATA\dlowapi-desktop-updater\pending\*.exe" } | Select-Object -First 1
    if (!$proc) {continue}
    $handle=$proc.Handle
    $argsLine=(Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)").CommandLine
    if ((Get-FileHash $proc.Path).Hash -ne $env:WAVEN_VERIFY_SHA) {throw 'Unknown package'}
    if (!$argsLine.Contains('--updated') -or !$argsLine.Contains('--force-run')) {throw 'Wrong flags'}
    $silent=$argsLine.Contains('/S')
    Write-Host "App updater requested relaunch. Explicit /S flag: $silent"
    if ($env:WAVEN_TARGET -eq '0.6.3' -and !$silent) { throw 'Client did not request silent installation' }
  }
  if ($proc.HasExited) {
    Write-Host "Installer exited $($proc.ExitCode) without input"
    if ($proc.ExitCode -ne 0) { throw 'Failed install' }
    break
  }
  $proc.Refresh()
  if (!$seenBanner -and $proc.MainWindowHandle -ne 0) {
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Windows.Forms
    $rect=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image=[System.Drawing.Bitmap]::new($rect.Width,$rect.Height)
    $graphics=[System.Drawing.Graphics]::FromImage($image)
    $graphics.CopyFromScreen($rect.Location,[System.Drawing.Point]::Empty,$rect.Size)
    $image.Save((Join-Path $PWD "status-$env:WAVEN_TARGET.png"),[System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose();$image.Dispose()
    $seenBanner=$true
    Write-Host "Installer status window: $($proc.MainWindowTitle)"
  }
} while ([DateTime]::UtcNow -lt $deadline)
if (!$proc -or !$proc.HasExited) {throw 'Installer did not complete automatically'}
$deadline=[DateTime]::UtcNow.AddSeconds(60)
do {
  Start-Sleep -Milliseconds 500
  $app=Get-Process Waven -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:WAVEN_TEST_EXE -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($app) {
    $line=(Get-CimInstance Win32_Process -Filter "ProcessId=$($app.Id)").CommandLine
    if (!$line.Contains('--updated')) {throw 'Missing --updated on relaunched app'}
    $version=(Get-Item $env:WAVEN_TEST_EXE).VersionInfo.ProductVersion
    if (!$version.StartsWith($env:WAVEN_TARGET)) {throw 'Incorrect product version'}
    Write-Host "Auto-started $version in the original custom directory, main window visible"
    exit 0
  }
} while ([DateTime]::UtcNow -lt $deadline)
throw 'No automatic relaunch'
