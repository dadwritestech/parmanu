# Installs parmanu's prebuilt anu.exe from npm, without needing node or npm.
#   irm https://parmanu.dev/install.ps1 | iex
# PARMANU_VERSION picks a version (default: latest); PARMANU_BIN_DIR the install folder (default: ~\.local\bin).
# Everything runs inside a function and fails with throw, so a problem never closes the shell that ran iex.

function Install-Parmanu {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $registry = if ($env:PARMANU_REGISTRY) { $env:PARMANU_REGISTRY } else { 'https://registry.npmjs.org' }
  $version = if ($env:PARMANU_VERSION) { $env:PARMANU_VERSION } else { 'latest' }
  $binDir = if ($env:PARMANU_BIN_DIR) { $env:PARMANU_BIN_DIR } else { Join-Path $HOME '.local\bin' }

  # A 32-bit shell on 64-bit Windows reports x86 in PROCESSOR_ARCHITECTURE and the real one in PROCESSOR_ARCHITEW6432.
  $arch = if ($env:PARMANU_ARCH) { $env:PARMANU_ARCH } elseif ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  $cpu = switch -Regex ($arch) {
    '^(AMD64|x64)$' { 'x64' }
    '^ARM64$' { 'arm64' }
    default { throw "parmanu: no prebuilt binary for Windows $arch. Anywhere with node: npm i -g parmanu" }
  }
  $target = "win32-$cpu"

  try {
    $manifest = Invoke-RestMethod -UseBasicParsing "$registry/@parmanu%2fcli-$target/$version"
  } catch {
    throw "parmanu: could not read @parmanu/cli-$target@$version from $registry ($($_.Exception.Message))"
  }
  $tarball = $manifest.dist.tarball
  $integrity = $manifest.dist.integrity
  if (-not $tarball -or -not $integrity) { throw "parmanu: the registry answer for @parmanu/cli-$target has no tarball" }

  if ($env:PARMANU_DRY_RUN) {
    Write-Output "target=$target"
    Write-Output "version=$($manifest.version)"
    Write-Output "tarball=$tarball"
    return
  }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("parmanu-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $tgz = Join-Path $tmp 'p.tgz'
    Invoke-WebRequest -UseBasicParsing $tarball -OutFile $tgz

    # npm's integrity is sha512-<base64 digest>.
    $sha = [Security.Cryptography.SHA512]::Create()
    $stream = [IO.File]::OpenRead($tgz)
    try { $have = [Convert]::ToBase64String($sha.ComputeHash($stream)) } finally { $stream.Dispose() }
    if ($have -ne $integrity.Substring(7)) { throw "parmanu: integrity check failed for $tarball; nothing was installed" }

    # Windows' own tar.exe (bsdtar, Windows 10 1803 and later). Named by path: a Git or MSYS tar earlier on PATH
    # reads C:\... as a remote host:path.
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (-not (Test-Path $tar)) { $tar = 'tar.exe' }
    & $tar -xzf $tgz -C $tmp
    if ($LASTEXITCODE -ne 0) { throw "parmanu: could not unpack $tarball" }
    $exe = Join-Path $tmp 'package\bin\anu.exe'
    if (-not (Test-Path $exe)) { throw 'parmanu: the package holds no bin\anu.exe' }

    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    Copy-Item $exe (Join-Path $binDir 'anu.exe') -Force
    Copy-Item $exe (Join-Path $binDir 'parmanu.exe') -Force
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }

  Write-Output "installed parmanu $($manifest.version) ($target) to $binDir"
  $norm = { param($p) $p.TrimEnd('\', '/').Replace('/', '\').ToLowerInvariant() }
  $onPath = ($env:Path -split ';' | Where-Object { $_ } | ForEach-Object { & $norm $_ }) -contains (& $norm $binDir)
  if ($onPath) {
    Write-Output 'run: anu'
  } else {
    Write-Output "$binDir is not on your PATH: add it in Settings > Environment variables, or run $binDir\anu.exe directly."
  }
}

Install-Parmanu
