# Installs the Herdr Bots mod into a Herdr app home (Windows PowerShell 5.1 and PowerShell 7).
# Run it through install.cmd (Windows' default execution policy refuses a downloaded .ps1), or as
# powershell -ExecutionPolicy Bypass -File .\install.ps1
#   install.cmd              copy the files (re-run to update)
#   install.cmd -Link        link instead, so edits here show up in Herdr at once
#   install.cmd -Uninstall   remove them; your bots stay
#   install.cmd -Check       say what is here and what is missing (exit 1: something required is)
#   install.cmd -WithDeps    also install what is missing, asking first (-Yes answers yes)
#   install.cmd -NoDeps      never ask about or install anything
# $env:HERDR_APP_HOME picks another app home (default: ~\.config\herdr-app).
# No admin rights and no Git Bash are needed to run it.
[CmdletBinding()]
param([switch]$Link, [switch]$Uninstall, [switch]$Check, [switch]$WithDeps, [switch]$NoDeps, [switch]$Yes)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Windows PowerShell downloads very slowly with its progress bar

# The official PortableGit release (github.com/git-for-windows/git): pinned, and checked before it runs.
$GitTag = 'v2.56.1.windows.2'
$GitBuilds = @{
  x64   = @{ File = 'PortableGit-2.56.1.2-64-bit.7z.exe'; Sha256 = '61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391' }
  arm64 = @{ File = 'PortableGit-2.56.1.2-arm64.7z.exe'; Sha256 = '6f417e0941afd7fb2db81ffea2984bb77b8df23e595cb183bc38fb3b6d43e30e' }
}

$IsWin = $env:OS -eq 'Windows_NT'
$UserHome = if ($IsWin) { $env:USERPROFILE } else { $env:HOME }
$AppHome = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $UserHome '.config/herdr-app' }
# A full path: .NET's own file calls don't follow PowerShell's current folder.
$AppHome = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($AppHome)
$LocalData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $UserHome 'AppData/Local' }
# The mod looks for the Git we unpack at exactly this place.
$PortableGit = Join-Path $LocalData 'herdr-bots\git'
$Mods = 'bots', 'bots-agents', 'bots-spaces'
$Marker = '.installed-by-herdr-bots'
$Here = $PSScriptRoot

function Say([string]$text) { Write-Host $text }

# ---- what is here ----

# The program on PATH, else the first of the given files; $null when neither.
function Find-Program([string]$name, [string[]]$places) {
  $cmd = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  foreach ($p in $places) { if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { return $p } }
  return $null
}
function Find-Hc { Find-Program 'hc' @((Join-Path $LocalData 'Programs\herdr-core\hc.exe'), (Join-Path $UserHome '.local/bin/hc.exe'), (Join-Path $UserHome '.local/bin/hc')) }
function Find-Claude { Find-Program 'claude' @((Join-Path $UserHome '.local/bin/claude.exe'), (Join-Path $UserHome '.local/bin/claude')) }
# A Git for Windows the mod will find: the places of mods/bots/win.js, git on PATH first.
function Find-GitForWindows {
  $roots = @()
  $git = Find-Program 'git' @()
  if ($git) {
    # git prints UTF-8; Windows PowerShell 5.1 would read it as the console's code page.
    $was = $null
    try { $was = [Console]::OutputEncoding; [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false }
    catch { $was = $null }   # no console to set: an ASCII path still reads right
    try {
      $exec = (& $git --exec-path) -replace '\\', '/'
      if ($exec -match '^(.*?)/(mingw64|mingw32|clangarm64)/libexec/git-core$') { $roots += $Matches[1] }
    } catch { Say "  note: $git did not run: $($_.Exception.Message)" }
    finally { if ($was) { try { [Console]::OutputEncoding = $was } catch { Say '  note: could not restore the console encoding.' } } }
  }
  if ($env:ProgramFiles) { $roots += (Join-Path $env:ProgramFiles 'Git') }
  $roots += (Join-Path $LocalData 'Programs\Git')
  $roots += $PortableGit
  if (${env:ProgramFiles(x86)}) { $roots += (Join-Path ${env:ProgramFiles(x86)} 'Git') }
  $roots += (Join-Path $UserHome 'scoop\apps\git\current')
  foreach ($r in $roots) { if (Test-Path -LiteralPath (Join-Path $r 'usr\bin\sh.exe')) { return $r } }
  return $null
}

$script:RequiredMissing = 0
function Line([string]$state, [string]$name, [string]$text) { Say ('  {0,-8} {1,-22} {2}' -f $state, $name, $text) }
function Need([string]$name, [string]$text) { Line 'MISSING' $name $text; $script:RequiredMissing = 1 }
function Optional([string]$name, [string]$text) { Line 'missing' $name "optional: $text" }
function Show-Report {
  Say 'Herdr Bots: what this computer has'
  if ($IsWin) {
    $g = Find-GitForWindows
    if ($g) { Line 'ok' 'Git for Windows' $g } else { Need 'Git for Windows' 'run: install.cmd -WithDeps   (or https://git-scm.com/download/win)' }
  }
  if (Test-Path -LiteralPath $AppHome -PathType Container) { Line 'ok' 'Herdr app home' $AppHome }
  else { Need 'Herdr app home' "${AppHome}: install Herdr (https://herdr.dev) and start it once, or set HERDR_APP_HOME" }
  $p = Find-Hc
  if ($p) { Line 'ok' 'hc (herdr-core)' $p } else { Need 'hc (herdr-core)' 'ships with Herdr: install or update Herdr (https://herdr.dev)' }
  $p = Find-Claude
  if ($p) { Line 'ok' 'claude' "$p (run ``claude`` once to sign in)" } else { Need 'claude' 'run: install.cmd -WithDeps   (or see https://code.claude.com/docs/en/setup)' }
  foreach ($o in @(
      @('herdr-app', 'ships with Herdr; without it, switch layouts yourself'),
      @('gh', 'pull-request state on workers (https://cli.github.com)'),
      @('opencode', 'only for bots on OpenCode (https://opencode.ai)'))) {
    $p = Find-Program $o[0] @()
    if ($p) { Line 'ok' $o[0] $p } else { Optional $o[0] $o[1] }
  }
}

# ---- installing what is missing ----

function Confirm-Step([string]$question) {
  if ($Yes) { return $true }
  if ([Console]::IsInputRedirected) { Say '  skipped (no terminal to ask on; -Yes installs it)'; return $false }
  return (Read-Host "$question [y/N]") -match '^(y|yes)$'
}
function Install-Git {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  if ($env:PROCESSOR_ARCHITECTURE -eq 'x86' -and $env:PROCESSOR_ARCHITEW6432 -eq $null) {
    throw 'No PortableGit for 32-bit Windows: install Git yourself (https://git-scm.com/download/win).'
  }
  $build = $GitBuilds[$arch]
  # HERDR_BOTS_GIT_URL: a mirror of the same file (it still has to match the pinned hash).
  $url = if ($env:HERDR_BOTS_GIT_URL) { $env:HERDR_BOTS_GIT_URL } else { "https://github.com/git-for-windows/git/releases/download/$GitTag/$($build.File)" }
  if (-not (Confirm-Step "Download Git for Windows ($($build.File), about 60 MB) into $PortableGit ?")) { return }
  $parent = Split-Path -Parent $PortableGit
  New-Item -ItemType Directory -Force -Path $parent | Out-Null
  $file = Join-Path $parent $build.File
  $unpack = "$PortableGit.new"
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Say "Downloading $url"
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
    $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
    if ($got -ne $build.Sha256) { throw "The download does not match the pinned SHA-256, so it was not run. Expected $($build.Sha256), got $got." }
    if (Test-Path -LiteralPath $unpack) { Remove-Item -LiteralPath $unpack -Recurse -Force }
    Say 'Unpacking (a few minutes)...'
    $p = Start-Process -FilePath $file -ArgumentList "-o`"$unpack`"", '-y' -Wait -PassThru
    if ($p.ExitCode -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $unpack 'usr\bin\sh.exe'))) { throw "Unpacking Git failed (exit $($p.ExitCode))." }
    if (Test-Path -LiteralPath $PortableGit) { Remove-Item -LiteralPath $PortableGit -Recurse -Force }
    [IO.Directory]::Move($unpack, $PortableGit)
    Say "Git for Windows is in $PortableGit"
  } finally {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    if (Test-Path -LiteralPath $unpack) { Remove-Item -LiteralPath $unpack -Recurse -Force }
  }
}
# $path (the registry's own text) with $dir added, or $null when an entry already names it.
function Add-PathEntry([string]$path, [string]$dir) {
  $want = $dir.TrimEnd('\')
  foreach ($entry in ($path -split ';')) {
    if ([Environment]::ExpandEnvironmentVariables($entry).TrimEnd('\') -eq $want) { return $null }
  }
  if (-not $path) { return $dir }
  return $path.TrimEnd(';') + ";$dir"
}
# Adds $dir to the user's PATH, keeping its %VAR% entries and its registry type. $true when added.
function Add-UserPath([string]$dir) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  try {
    $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $new = Add-PathEntry $raw $dir
    if ($null -eq $new) { return $false }
    $kind = if (@($key.GetValueNames()) -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    $key.SetValue('Path', $new, $kind)
  } finally { $key.Close() }
  # Setting and removing any variable tells running programs that the environment changed.
  [Environment]::SetEnvironmentVariable('HERDR_BOTS_PATH_CHANGED', '1', 'User')
  [Environment]::SetEnvironmentVariable('HERDR_BOTS_PATH_CHANGED', $null, 'User')
  return $true
}
# Anthropic's native installer (https://code.claude.com/docs/en/setup). It handles no credentials of ours.
function Install-Claude {
  if (-not $IsWin) { Say '  On this system run ./install.sh --with-deps instead.'; return }
  if (-not (Confirm-Step "Install Claude Code with Anthropic's installer (https://claude.ai/install.ps1) and put it on your PATH?")) { return }
  $shell = (Get-Process -Id $PID).Path
  # In a shell of its own: the installer may exit.
  & $shell -NoProfile -ExecutionPolicy Bypass -Command '[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; irm https://claude.ai/install.ps1 | iex'
  if ($LASTEXITCODE -ne 0) { throw 'Claude Code did not install; see https://code.claude.com/docs/en/setup' }
  $bin = Join-Path $UserHome '.local\bin'
  if (-not (Test-Path -LiteralPath (Join-Path $bin 'claude.exe'))) { throw "The installer finished but there is no claude.exe in $bin." }
  if (Add-UserPath $bin) { Say "Added $bin to your PATH. Restart Herdr so that it sees it." }
  Say 'Run `claude` once to sign in.'
}
function Install-Deps {
  if ($IsWin -and -not (Find-GitForWindows)) { Say 'Git for Windows is missing (the mod needs its Unix tools).'; Install-Git }
  if (-not (Find-Claude)) { Say 'Claude Code (claude) is missing.'; Install-Claude }
}

# ---- files ----

function Test-There([string]$path) { return $null -ne (Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue) }
function Test-Link([string]$path) {
  $i = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  return [bool]($i -and ($i.Attributes -band [IO.FileAttributes]::ReparsePoint))
}
# Removes what is at $path. A link goes by itself, never what it points to.
function Remove-There([string]$path) {
  if (-not $path) { throw 'Remove-There: empty path' }
  if (-not (Test-There $path)) { return }
  $item = Get-Item -LiteralPath $path -Force
  if (Test-Link $path) {
    if ($item.PSIsContainer -and $IsWin) { [IO.Directory]::Delete($path, $false) } else { [IO.File]::Delete($path) }
  } else { Remove-Item -LiteralPath $path -Recurse -Force }
}
# A link whose target is taken letter for letter: New-Item reads [ ] in a target as a wildcard.
function New-Link([string]$path, [string]$target) {
  if ($IsWin) {
    # A junction needs no admin rights; a file link needs Developer Mode.
    $kind = if (Test-Path -LiteralPath $target -PathType Container) { '/J ' } else { '' }
    $p = Start-Process -FilePath $env:ComSpec -ArgumentList "/d /s /c `"mklink $kind`"$path`" `"$target`"`"" -Wait -PassThru -WindowStyle Hidden
    if ($p.ExitCode -ne 0) { throw "Could not link $path to $target." }
  } elseif (Test-Path -LiteralPath $target -PathType Container) { [void][IO.Directory]::CreateSymbolicLink($path, $target) }
  else { [void][IO.File]::CreateSymbolicLink($path, $target) }
}
# A rename: instant, and it never moves into a folder that is already there.
function Move-There([string]$from, [string]$to) {
  if ((Get-Item -LiteralPath $from -Force).PSIsContainer) { [IO.Directory]::Move($from, $to) } else { [IO.File]::Move($from, $to) }
}
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
function Get-Backup([string]$path) {
  $b = "$path.bak-$Stamp"; $n = 1
  while (Test-There $b) { $b = "$path.bak-$Stamp-$n"; $n++ }
  return $b
}
function Test-SameFile([string]$a, [string]$b) {
  return (Get-FileHash -LiteralPath $a).Hash -eq (Get-FileHash -LiteralPath $b).Hash
}

$Layout = Join-Path $AppHome 'layouts/main-bots.json'
$OurLayout = Join-Path $Here 'layouts/main-bots.json'

function Assert-AppHome {
  if (-not (Test-Path -LiteralPath $AppHome -PathType Container)) { throw "No Herdr app home at $AppHome. Start Herdr once first (or set HERDR_APP_HOME)." }
}

function Uninstall-Mods {
  Assert-AppHome
  foreach ($m in $Mods) {
    $dest = Join-Path $AppHome "mods/$m"
    if (-not (Test-There $dest)) { continue }
    if ((Test-Link $dest) -or (Test-Path -LiteralPath (Join-Path $dest $Marker))) { Remove-There $dest }
    else { $b = Get-Backup $dest; Move-There $dest $b; Say "$m was not installed by this script: kept it as $(Split-Path -Leaf $b)" }
  }
  if (Test-There $Layout) {
    if ((Test-Link $Layout) -or (Test-SameFile $Layout $OurLayout)) { Remove-There $Layout }
    else { $b = Get-Backup $Layout; Move-There $Layout $b; Say "the layout had been changed: kept it as $(Split-Path -Leaf $b)" }
  }
  Say 'Removed the mods and the main-bots layout. Your bots in ~/.herdr/bots are untouched.'
  Say 'Switch to another layout in Herdr if main-bots is showing.'
}

# Everything is first copied (or linked) next to where it goes, then swapped in by renaming. A
# failure at any point puts back what was there, so there is never a half install.
function Install-Mods {
  Assert-AppHome
  New-Item -ItemType Directory -Force -Path (Join-Path $AppHome 'mods'), (Join-Path $AppHome 'layouts') | Out-Null
  $stage = Join-Path $AppHome ".herdr-bots-new.$PID"
  New-Item -ItemType Directory -Path $stage | Out-Null
  $done = New-Object System.Collections.ArrayList
  $keepStage = $false
  try {
    $items = @()
    foreach ($m in $Mods) {
      $from = Join-Path $Here "mods/$m"
      $staged = Join-Path $stage $m
      if ($Link) {
        New-Link $staged $from
      } else {
        Copy-Item -LiteralPath $from -Destination $staged -Recurse
        New-Item -ItemType File -Path (Join-Path $staged $Marker) | Out-Null
      }
      $dest = Join-Path $AppHome "mods/$m"
      $items += @{ Staged = $staged; Dest = $dest; Drop = ((Test-Link $dest) -or (Test-Path -LiteralPath (Join-Path $dest $Marker))) }
    }
    $staged = Join-Path $stage 'layout'
    $linked = $false
    if ($Link) {
      try { New-Link $staged $OurLayout; $linked = $true }
      catch { Say 'note: this account may not link files (needs Developer Mode): the layout is copied.' }
    }
    if (-not $linked) { Copy-Item -LiteralPath $OurLayout -Destination $staged }
    # Only a link or the very file we ship may be dropped: anything else may hold the owner's edits.
    $drop = $false
    if (Test-There $Layout) { $drop = (Test-Link $Layout) -or (Test-SameFile $Layout $OurLayout) }
    $items += @{ Staged = $staged; Dest = $Layout; Drop = $drop }

    foreach ($it in $items) {
      $state = @{ Dest = $it.Dest; Kept = $null; New = $false }
      [void]$done.Add($state)
      if (Test-There $it.Dest) {
        if ($it.Drop) { $to = Join-Path $stage "old.$(Split-Path -Leaf $it.Dest)" } else { $to = Get-Backup $it.Dest }
        Move-There $it.Dest $to
        $state.Kept = $to
        if (-not $it.Drop) { Say "kept the old $(Split-Path -Leaf $it.Dest) as $(Split-Path -Leaf $to)" }
      }
      Move-There $it.Staged $it.Dest
      $state.New = $true
    }
  } catch {
    $why = $_.Exception.Message
    foreach ($s in $done) {
      # Each on its own: one that is held must not stop the others from going back.
      try {
        if ($s.New) { Remove-There $s.Dest }
        if ($s.Kept) { Move-There $s.Kept $s.Dest }
      } catch {
        $keepStage = $true
        Say "  could not put back $($s.Dest)$(if ($s.Kept) { " from $($s.Kept)" }): $($_.Exception.Message)"
      }
    }
    # The staging folder may hold the only copy of what was there: it is kept then.
    if ($keepStage) { throw "Install failed and not everything could be put back. What was there is kept in $stage (old.*): move it back by hand. Cause: $why" }
    throw "Install failed, nothing was changed in $AppHome (if Herdr holds the files, close it and run this again): $why"
  } finally {
    if (-not $keepStage) {
      try {
        foreach ($left in @(Get-ChildItem -LiteralPath $stage -Force)) { Remove-There $left.FullName }
        Remove-Item -LiteralPath $stage -Force
      } catch { Say "note: could not remove ${stage}: $($_.Exception.Message)" }
    }
  }

  $how = if ($Link) { 'link' } else { 'copy' }
  Say "Installed ($how) into $AppHome"
  if (-not $NoDeps) {
    if ($IsWin -and -not (Find-GitForWindows)) { Say 'note: Git for Windows was not found; the mod needs it. Run: install.cmd -WithDeps' }
    if (-not (Find-Claude)) { Say "note: 'claude' (Claude Code) was not found; bots run on it by default. Run: install.cmd -WithDeps" }
    if (-not (Find-Hc)) { Say "note: 'hc' (herdr-core) was not found; it ships with Herdr." }
  }
  $app = Find-Program 'herdr-app' @()
  $running = $false
  if ($app) { try { & $app status | Out-Null; $running = $LASTEXITCODE -eq 0 } catch { Say "note: herdr-app did not run: $($_.Exception.Message)" } }
  if ($running) {
    # Piped, so it is waited for: herdr-app.exe is a window program, and run bare it leaves the exit
    # code of the call before it.
    & $app check (Join-Path $AppHome 'mods/bots') | Out-Host
    if ($LASTEXITCODE -ne 0) { Say 'herdr-app check reported a problem with mods/bots (see above).' }
    & $app do layout.switch --name main-bots | Out-Null
    if ($LASTEXITCODE -eq 0) { Say 'Switched Herdr to the main-bots layout.'; return }
  }
  Say 'Open Herdr, then switch layouts until the Bots list shows in the sidebar.'
}

try {
  if ($Check) {
    Show-Report
    foreach ($m in $Mods) {
      if (Test-Path -LiteralPath (Join-Path $AppHome "mods/$m")) { Line 'ok' "mod $m" 'installed' } else { Line '-' "mod $m" 'not installed' }
    }
    if ($script:RequiredMissing) { Say 'Something required is MISSING (see above).' } else { Say 'Everything required is here.' }
    exit $script:RequiredMissing
  }
  if ($Uninstall) { Uninstall-Mods; exit 0 }
  if (-not $NoDeps -and ($WithDeps -or $Yes -or -not [Console]::IsInputRedirected)) {
    try { Install-Deps } catch { Say "Could not install a dependency: $($_.Exception.Message)" }
  }
  Install-Mods
  exit 0
} catch {
  Say "Error: $($_.Exception.Message)"
  exit 1
}
