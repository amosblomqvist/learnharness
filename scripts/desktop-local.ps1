# desktop-local.ps1 — build this fork's Windows desktop app and update the
# installed copy in one go (npm run desktop:local; run with pwsh 7).
#
#   1. close every running LearnHarness (forced: unsaved work in a session
#      in progress is lost)
#   2. clear the old dist\ and .next\standalone so nothing stale is packaged
#   3. next build → curate the server payload → electron-builder, stamped
#      lhLocalBuild=true so the local build runs no auto-updater
#   4. install silently over %LOCALAPPDATA%\Programs\learnharness
#   5. confirm the installed copy carries the local-build stamp
#   6. delete dist\ (kept when any step fails, for inspection)
#   7. open the installed app
#
# The app's data (%APPDATA%\LearnHarness) is never touched.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$installDir = Join-Path $env:LOCALAPPDATA 'Programs\learnharness'
$installedExe = Join-Path $installDir 'LearnHarness.exe'

function Step([string]$text) { Write-Host "`n==> $text" -ForegroundColor Cyan }

function Invoke-Checked([string]$label, [scriptblock]$command) {
	& $command
	if ($LASTEXITCODE -ne 0) { throw "$label failed (exit $LASTEXITCODE); dist\ is kept for inspection." }
}

Step 'Closing running LearnHarness'
$running = Get-Process -Name LearnHarness -ErrorAction SilentlyContinue
if ($running) {
	$running | Stop-Process -Force
	$deadline = (Get-Date).AddSeconds(30)
	while ((Get-Process -Name LearnHarness -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
	if (Get-Process -Name LearnHarness -ErrorAction SilentlyContinue) { throw 'LearnHarness did not exit within 30s.' }
	Write-Host "closed $($running.Count) process(es)"
} else {
	Write-Host 'not running'
}

Step 'Clearing old build output'
foreach ($path in @('dist', '.next\standalone')) {
	if (Test-Path $path) { Remove-Item -Recurse -Force $path }
}

Step 'Building the app'
Invoke-Checked 'next build' { npm run build }

Step 'Curating the server payload'
Invoke-Checked 'build-server' { node scripts/build-server.mjs }

Step 'Packaging (local build: auto-update off)'
Invoke-Checked 'electron-builder' { npx electron-builder --win --x64 --publish never '-c.extraMetadata.lhLocalBuild=true' }

$installer = Get-ChildItem dist -Filter 'LearnHarness-*-x64-setup.exe' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installer) { throw 'No installer found in dist\; dist\ is kept for inspection.' }

Step "Installing $($installer.Name) silently"
$install = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "Installer exited with $($install.ExitCode); dist\ is kept for inspection." }
if (-not (Test-Path $installedExe)) { throw "Installed app not found at $installedExe; dist\ is kept for inspection." }

Step 'Checking the installed copy'
$asar = Join-Path $installDir 'resources\app.asar'
$stamp = node -e "const a=require('@electron/asar');const p=JSON.parse(a.extractFile(process.argv[1],'package.json').toString());console.log(p.version+' '+(p.lhLocalBuild===true||p.lhLocalBuild==='true'))" $asar
if ($LASTEXITCODE -ne 0) { throw 'Could not read the installed app.asar; dist\ is kept for inspection.' }
$version, $isLocal = $stamp -split ' '
if ($isLocal -ne 'true') { throw "Installed $version is missing the local-build stamp; dist\ is kept for inspection." }
Write-Host "installed $version (local build) at $installDir"

Step 'Deleting dist\'
Remove-Item -Recurse -Force dist

Step 'Opening LearnHarness'
Start-Process -FilePath $installedExe
Write-Host "`nDone." -ForegroundColor Green
