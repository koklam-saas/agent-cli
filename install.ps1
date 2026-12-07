# Koklam 商户 AI 助手 CLI 安装脚本（Windows 10/11 x64，PowerShell 5.1 及以上，无需 Node.js）。
# 用法：irm https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.ps1 | iex
# 指定参数：& ([scriptblock]::Create((irm https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.ps1))) -Version 0.2.0
# 从 GitHub Releases 下载程序，核对 SHA256SUMS 通过后才解压、安装并运行。
# 参数：-Version <版本>（默认最新）；-InstallDir <目录>（默认 %LOCALAPPDATA%\koklam\bin）
param(
  [string]$Version = '',
  [string]$InstallDir = ''
)

# 主体放在子作用域里：`irm … | iex` 是在当前会话作用域执行的，不包一层的话下面改的
# $ErrorActionPreference / $ProgressPreference 会留在用户的终端里。
& {
  $ErrorActionPreference = 'Stop'
  # Windows PowerShell 5.1 的进度条会让大文件下载慢到不可用，先关掉。
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $Repo = 'koklam-saas/agent-cli'
  $ApiBaseUrl = 'http://103.236.88.53:35590'

  # 用 throw 而不是 exit：`irm … | iex` 方式运行时，exit 会直接关掉整个 PowerShell 窗口，错误信息一闪而过看不见。
  function Fail([string]$Message) {
    Write-Host "✗ $Message" -ForegroundColor Red
    throw 'koklam 安装已中止'
  }

  $osArchitecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
  if ($osArchitecture -eq 'Arm64') { Fail 'koklam 暂不支持 Windows arm64。' }
  elseif ($osArchitecture -ne 'X64') { Fail "不支持的 CPU 架构：$osArchitecture" }

  if (-not (Get-Command tar.exe -ErrorAction SilentlyContinue)) {
    Fail ('系统缺少 tar.exe（Windows 10 1803 及以上自带），请手动下载：https://github.com/' + $Repo + '/releases')
  }

  if ([string]::IsNullOrWhiteSpace($Version)) {
    try {
      $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ 'User-Agent' = 'koklam-install' }
      $Version = ([string]$release.tag_name).TrimStart('v')
    } catch {
      Fail "无法获取最新版本号：$($_.Exception.Message)。可指定版本重试：-Version <版本>"
    }
  }
  # 接受 0.2.0 或 v0.2.0；版本号会拼进下载地址，字符集必须收紧。
  $Version = $Version.Trim().TrimStart('v')
  if ($Version -notmatch '^[0-9][0-9A-Za-z.-]*$') { Fail "版本号格式不正确：$Version（应形如 0.2.0）" }

  $base = "https://github.com/$Repo/releases/download/v$Version"
  $archive = "koklam-$Version-win32-x64.tar.gz"
  $sums = "SHA256SUMS-$Version"
  $work = Join-Path ([IO.Path]::GetTempPath()) ('koklam-install-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $work | Out-Null

  try {
    Write-Host "▸ 下载 koklam $Version（win32-x64）"
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$sums" -OutFile (Join-Path $work $sums)
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$archive" -OutFile (Join-Path $work $archive)
    } catch {
      Fail "下载失败：$($_.Exception.Message)。请确认版本 $Version 已发布。"
    }

    # 校验在解压与运行之前完成：清单与归档都必须来自同一发行版，且摘要逐字相等。
    $line = Get-Content (Join-Path $work $sums) | Where-Object { $_ -match ('\s+' + [regex]::Escape($archive) + '$') } | Select-Object -First 1
    if (-not $line) { Fail "$sums 里没有 $archive 的摘要，停止安装" }
    $expected = (($line -split '\s+')[0]).ToLowerInvariant()
    $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $work $archive)).Hash.ToLowerInvariant()
    if ($expected -notmatch '^[0-9a-f]{64}$' -or $actual -ne $expected) {
      Fail "校验失败：期望 $expected，实际 $actual。文件可能损坏或被篡改，停止安装"
    }
    Write-Host '✓ SHA-256 校验通过'

    & tar.exe -xzf (Join-Path $work $archive) -C $work
    if ($LASTEXITCODE -ne 0) { Fail '解压失败' }
    $extracted = Join-Path $work 'koklam.exe'
    if (-not (Test-Path $extracted)) { Fail '压缩包里没有 koklam.exe，停止安装' }

    if ([string]::IsNullOrWhiteSpace($InstallDir)) { $InstallDir = Join-Path $env:LOCALAPPDATA 'koklam\bin' }
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    $target = Join-Path $InstallDir 'koklam.exe'
    try {
      # 正在运行的旧版本会被锁定，先写同目录临时文件再替换。
      Copy-Item $extracted ($target + '.new') -Force
      Move-Item ($target + '.new') $target -Force
    } catch {
      Fail "写入 $target 失败：$($_.Exception.Message)。请先关闭正在运行的 koklam 后重试"
    }
  } finally {
    Remove-Item -Recurse $work -ErrorAction SilentlyContinue
  }

  & $target --version | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "安装后的程序无法运行：$target" }
  Write-Host "✓ koklam $Version 已安装到 $target"

  $userPath = [string][Environment]::GetEnvironmentVariable('Path', 'User')
  if (($userPath -split ';') -notcontains $InstallDir) {
    $newPath = ($userPath.TrimEnd(';') + ';' + $InstallDir).TrimStart(';')
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "已把 $InstallDir 加入用户 PATH，重新打开终端后生效"
  }

  Write-Host ''
  Write-Host '下一步：'
  Write-Host '  1. 配置云端地址：'
  Write-Host "       setx KOKLAM_API_BASE_URL $ApiBaseUrl"
  Write-Host '  2. 扫码登录（用 Koklam App 扫一扫并确认）：'
  Write-Host '       koklam agent login'
  Write-Host '  3. 给你的 AI 助手安装 Skill：'
  Write-Host '       koklam skill install'
}
