# Stops the NEXORA that start.bat started from THIS folder (and closes its window). Nothing else is touched.
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$found = 0
foreach ($p in Get-CimInstance Win32_Process -Filter "Name='node.exe'") {
  if ($p.CommandLine -notmatch 'server[\\/]index\.js') { continue }
  $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)"
  if (-not $parent -or $parent.CommandLine -notmatch 'start\.bat' -or $parent.CommandLine -notmatch [regex]::Escape($root)) { continue }
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
  Stop-Process -Id $parent.ProcessId -Force -ErrorAction SilentlyContinue
  Write-Host "  NEXORA е спрян (процес $($p.ProcessId)) и прозорецът му е затворен."
  $found++
}
if ($found -eq 0) { Write-Host "  NEXORA не работи - няма процес, пуснат от start.bat в тази папка." }
