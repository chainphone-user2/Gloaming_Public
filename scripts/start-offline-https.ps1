$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
$privateDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'NarrativeWorkbench\offline-https'
$openssl = 'C:\Program Files\Git\usr\bin\openssl.exe'
$address = '192.168.1.21'
# Existing installations are managed without requiring OpenSSL on every launch.
if ((Test-Path (Join-Path $privateDirectory 'server.crt')) -and (Test-Path (Join-Path $privateDirectory 'root-ca.crt')) -and (Test-Path (Join-Path $privateDirectory 'server.key')) -and (Test-Path (Join-Path $privateDirectory 'admin-secret.txt'))) { & node.exe (Join-Path $PSScriptRoot 'workbench-service.mjs') start; exit $LASTEXITCODE }
if (!(Test-Path $openssl)) { throw 'OpenSSL not found.' }
if (!(Test-Path (Join-Path $projectDirectory 'dist\sw.js'))) { throw 'Build the project before starting HTTPS.' }
if (!(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object IPAddress -eq $address)) { throw 'LAN IP changed. Update the certificate configuration first.' }
if (Get-NetTCPConnection -LocalPort 8791 -State Listen -ErrorAction SilentlyContinue) { & node.exe (Join-Path $PSScriptRoot 'workbench-service.mjs') start; exit $LASTEXITCODE }
New-Item -ItemType Directory -Path $privateDirectory -Force | Out-Null
$setupLockPath = Join-Path $privateDirectory 'certificate-setup.lock'
$setupLock = [System.IO.File]::Open($setupLockPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
try {
$rootKey = Join-Path $privateDirectory 'root-ca.key'
$rootCert = Join-Path $privateDirectory 'root-ca.crt'
$serverKey = Join-Path $privateDirectory 'server.key'
$serverCert = Join-Path $privateDirectory 'server.crt'
function Invoke-OpenSSL([string[]]$Arguments) {
    & $openssl @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'OpenSSL failed; service was not started.' }
}
if (!(Test-Path $serverCert)) {
    if ((Test-Path $rootKey) -or (Test-Path $rootCert) -or (Test-Path $serverKey)) { throw 'Incomplete certificate setup. Inspect the private directory before retrying.' }
    Invoke-OpenSSL @('req','-x509','-newkey','rsa:2048','-nodes','-keyout',$rootKey,'-out',$rootCert,'-days','1825','-subj','/CN=Narrative Workbench Personal Offline CA','-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign')
    $csr = Join-Path $privateDirectory 'server.csr'
    $extensions = Join-Path $privateDirectory 'server.ext'
    @("basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature,keyEncipherment", "extendedKeyUsage=serverAuth", "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:$address") | Set-Content -LiteralPath $extensions -Encoding Ascii
    Invoke-OpenSSL @('req','-new','-newkey','rsa:2048','-nodes','-keyout',$serverKey,'-out',$csr,'-subj','/CN=Narrative Workbench LAN')
    Invoke-OpenSSL @('x509','-req','-in',$csr,'-CA',$rootCert,'-CAkey',$rootKey,'-CAcreateserial','-out',$serverCert,'-days','365','-sha256','-extfile',$extensions)
}
Invoke-OpenSSL @('verify','-CAfile',$rootCert,'-verify_ip',$address,$serverCert)
# Only the public certificate is exposed. Private keys remain outside the project.
Copy-Item -LiteralPath $rootCert -Destination (Join-Path $projectDirectory 'dist\workbench-offline-ca.crt')
$secretPath = Join-Path $privateDirectory 'admin-secret.txt'
if (!(Test-Path $secretPath)) {
    $random = New-Object byte[] 32
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($random) } finally { $generator.Dispose() }
    [Convert]::ToBase64String($random) | Set-Content -LiteralPath $secretPath -Encoding Ascii
}
} finally {
    $setupLock.Dispose()
    Remove-Item -LiteralPath $setupLockPath
}
& node.exe (Join-Path $PSScriptRoot 'workbench-service.mjs') start
exit $LASTEXITCODE
