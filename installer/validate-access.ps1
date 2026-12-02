$ErrorActionPreference = 'Stop'
$key = [Environment]::GetEnvironmentVariable('GIOVAN_PETS_SETUP_ACCESS', 'Process')
[Environment]::SetEnvironmentVariable('GIOVAN_PETS_SETUP_ACCESS', $null, 'Process')
if ($null -eq $key) { exit 10 }
$key = $key.Trim()
if ($key -cnotmatch '^pet_[a-f0-9]{64}$') { exit 10 }

# Use the same authenticated feed as Electron, without downloading or following redirects.
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $request = [Net.HttpWebRequest][Net.WebRequest]::Create('https://serve.giovan.cn/updates/pets/windows/x64/latest.yml')
    $request.Method = 'HEAD'
    $request.AllowAutoRedirect = $false
    $request.Timeout = 10000
    $request.ReadWriteTimeout = 10000
    $request.Headers['Authorization'] = 'Bearer ' + $key
    $response = [Net.HttpWebResponse]$request.GetResponse()
    try {
        if ([int]$response.StatusCode -ne 200 -or $response.ContentType -notmatch '^text/yaml(?:;|$)') { exit 12 }
    } finally { $response.Dispose() }
} catch [Net.WebException] {
    $rejected = $_.Exception.Response
    if ($null -ne $rejected) {
        $status = [int]$rejected.StatusCode
        $rejected.Dispose()
        if ($status -eq 401 -or $status -eq 403) { exit 11 }
    }
    exit 12
} catch { exit 12 }

$temp = $null
$bytes = $null
try {
    Add-Type -AssemblyName System.Security
    $bytes = [Text.Encoding]::UTF8.GetBytes($key)
    $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    $dir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'GiovanPets'
    [void][IO.Directory]::CreateDirectory($dir)
    $target = Join-Path $dir 'setup-access.dpapi'
    $temp = Join-Path $dir ([Guid]::NewGuid().ToString() + '.tmp')
    [IO.File]::WriteAllBytes($temp, $protected)
    if ([IO.File]::Exists($target)) {
        [IO.File]::Replace($temp, $target, [NullString]::Value)
    } else { [IO.File]::Move($temp, $target) }
} catch {
    exit 13
} finally {
    if ($null -ne $bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
    if ($null -ne $temp) { [IO.File]::Delete($temp) }
}
exit 0
