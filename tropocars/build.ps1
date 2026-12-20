# Builds TropoCARS.exe with the C# compiler that ships with Windows (.NET Framework 4.8): no SDK needed.
# Also builds and runs the checks (TropoCARS.Tests.exe); the build fails if one fails.
param([string]$Out)   # optional output folder (default: .\bin)
$ErrorActionPreference = 'Stop'
$fw  = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$out = if ($Out) { $Out } else { Join-Path $PSScriptRoot 'bin' }
New-Item -ItemType Directory -Force $out | Out-Null
$src = Get-ChildItem (Join-Path $PSScriptRoot 'src') -Filter *.cs | ForEach-Object { $_.FullName }

& "$fw\csc.exe" /nologo /target:winexe /optimize+ /platform:anycpu /warn:3 /codepage:65001 `
    "/out:$out\TropoCARS.exe" "/win32icon:$PSScriptRoot\tropocars.ico" `
    /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /r:System.Security.dll /r:System.IO.Compression.dll `
    $src
if ($LASTEXITCODE -ne 0) { throw "Build failed (TropoCARS)" }

$testSrc = @('Sim.cs', 'SimConnectLink.cs', 'XPlaneLink.cs', 'Update.cs', 'Api.cs') | ForEach-Object { Join-Path $PSScriptRoot "src\$_" }
& "$fw\csc.exe" /nologo /target:exe /platform:anycpu /warn:3 /codepage:65001 "/out:$out\TropoCARS.Tests.exe" /r:System.dll /r:System.Core.dll /r:System.Web.Extensions.dll /r:System.IO.Compression.dll /r:System.Security.dll `
    $testSrc (Join-Path $PSScriptRoot 'test\Tests.cs')
if ($LASTEXITCODE -ne 0) { throw "Build failed (tests)" }
& "$out\TropoCARS.Tests.exe"
if ($LASTEXITCODE -ne 0) { throw "TropoCARS checks failed" }
Write-Host "Built $out\TropoCARS.exe"
