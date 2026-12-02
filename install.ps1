# cortana installer for Windows.
#   irm https://raw.githubusercontent.com/churnware/cortana/main/install.ps1 | iex
#
# Environment:
#   CORTANA_INSTALL_DIR  where the app goes          (default %LOCALAPPDATA%\cortana)
#   CORTANA_REF          branch or tag to install    (default: the latest release)
#   CORTANA_ADD_TO_PATH  1 / 0 to skip the PATH prompt

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  $repo = 'churnware/cortana'
  $ref = $env:CORTANA_REF
  $dir = if ($env:CORTANA_INSTALL_DIR) { $env:CORTANA_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'cortana' }
  $bin = Join-Path $dir 'bin'

  function Step($m) { Write-Host "  $([char]0x25C6) " -ForegroundColor Cyan -NoNewline; Write-Host $m }
  function Ok($m) { Write-Host "  $([char]0x25CF) " -ForegroundColor Green -NoNewline; Write-Host $m }
  function Warn($m) { Write-Host "  $([char]0x25B2) " -ForegroundColor Yellow -NoNewline; Write-Host $m }
  function Ask($q) {
    if (-not [Environment]::UserInteractive) { return $false }
    try { $r = Read-Host "  ? $q [Y/n]" } catch { return $false }
    return -not ($r -match '^[nN]')
  }

  Write-Host "`n  cortana " -NoNewline; Write-Host "installer`n" -ForegroundColor DarkGray

  $bun = Get-Command bun -ErrorAction SilentlyContinue
  if (-not $bun) {
    $env:Path = "$env:USERPROFILE\.bun\bin;$env:Path"
    $bun = Get-Command bun -ErrorAction SilentlyContinue
  }
  if (-not $bun) {
    if (-not (Ask 'Bun is not installed. Install it now (https://bun.sh)?')) { throw 'cortana needs Bun: https://bun.sh' }
    powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://bun.sh/install.ps1 | iex' | Out-Null
    $env:Path = "$env:USERPROFILE\.bun\bin;$env:Path"
    $bun = Get-Command bun -ErrorAction Stop
  }
  Ok "Bun $(& $bun.Source --version)"

  if (-not $ref) {
    try { $ref = (Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest" -UseBasicParsing).tag_name } catch {}
    if (-not $ref) { $ref = 'main'; Warn 'No release found; installing main' }
  }

  Step "Downloading $repo@$ref"
  $tmp = Join-Path ([IO.Path]::GetTempPath()) "cortana-$([guid]::NewGuid().ToString('N'))"
  New-Item -ItemType Directory -Force $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'src.zip'
    Invoke-WebRequest "https://codeload.github.com/$repo/zip/$ref" -OutFile $zip -UseBasicParsing
    Expand-Archive $zip -DestinationPath $tmp -Force
    $src = Get-ChildItem $tmp -Directory | Select-Object -First 1
    if (Test-Path $dir) {
      $pkg = Join-Path $dir 'package.json'
      if (-not ((Test-Path $pkg) -and (Select-String -Path $pkg -Pattern '"name": "cortana"' -Quiet))) {
        throw "$dir exists and is not a cortana install; set CORTANA_INSTALL_DIR"
      }
      Remove-Item $dir -Recurse -Force
    }
    New-Item -ItemType Directory -Force (Split-Path $dir) | Out-Null
    Move-Item $src.FullName $dir
    # `cortana update` reads this to tell release installs from branch installs.
    Set-Content (Join-Path $dir 'install.json') "{ `"ref`": `"$ref`" }" -Encoding ASCII
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }

  Step 'Installing dependencies'
  Push-Location $dir
  try { & $bun.Source install --production --silent; if ($LASTEXITCODE) { throw 'bun install failed' } } finally { Pop-Location }

  New-Item -ItemType Directory -Force $bin | Out-Null
  Set-Content (Join-Path $bin 'cortana.cmd') "@echo off`r`n`"$($bun.Source)`" `"$dir\src\index.ts`" %*" -Encoding ASCII
  Ok "Installed to $dir"

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (($userPath -split ';') -contains $bin) {
    Ok 'cortana is already on PATH'
  } else {
    $add = switch ($env:CORTANA_ADD_TO_PATH) { '1' { $true } '0' { $false } default { Ask 'Add cortana to your PATH?' } }
    if ($add) {
      $newPath = if ($userPath) { "$($userPath.TrimEnd(';'));$bin" } else { $bin }
      [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
      $env:Path = "$bin;$env:Path"
      Ok 'Added to your user PATH; open a new terminal to use it everywhere'
    } else {
      Warn "Not on PATH. Run it as $bin\cortana.cmd"
    }
  }

  Write-Host "`n  Next: " -NoNewline
  Write-Host 'cortana login' -ForegroundColor Cyan -NoNewline
  Write-Host ', then ' -NoNewline
  Write-Host 'cortana launch' -ForegroundColor Cyan
  Write-Host ''
}
