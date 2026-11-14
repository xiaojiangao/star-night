param(
  [switch]$TrustLocal
)

$ErrorActionPreference = 'Stop'
$subject = 'CN=StartNight Dev, O=StartNight, C=CN'
$certDir = Join-Path $env:USERPROFILE '.startnight\certs'
New-Item -ItemType Directory -Force -Path $certDir | Out-Null

$cert = Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.Subject -eq $subject -and $_.HasPrivateKey } |
  Sort-Object NotAfter -Descending |
  Select-Object -First 1

if (-not $cert) {
  Write-Output 'Creating a self-signed development certificate...'
  $cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject $subject `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyUsage DigitalSignature `
    -KeyAlgorithm RSA `
    -KeyLength 3072 `
    -HashAlgorithm SHA256 `
    -NotAfter (Get-Date).AddYears(3)
}

$cerPath = Join-Path $certDir 'startnight-dev.cer'
Export-Certificate -Cert $cert -FilePath $cerPath -Force | Out-Null

if ($TrustLocal) {
  # Local development only. Other machines will still see an untrusted publisher
  # unless they import this CER and explicitly trust it.
  Import-Certificate -FilePath $cerPath -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
  Import-Certificate -FilePath $cerPath -CertStoreLocation 'Cert:\CurrentUser\TrustedPublisher' | Out-Null
}

$targets = @()
$portable = Get-ChildItem (Join-Path (Get-Location) 'release') -Filter 'StartNight-*-portable.exe' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if ($portable) { $targets += $portable.FullName }
$setup = Get-ChildItem (Join-Path (Get-Location) 'release') -Filter 'StartNight-*-setup.exe' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
if ($setup) { $targets += $setup.FullName }
$unpacked = Join-Path (Get-Location) 'release\win-unpacked\StartNight.exe'
if (Test-Path $unpacked) { $targets += $unpacked }

if (-not $targets.Count) {
  throw 'No release artifact found; run npm run dist first'
}

foreach ($target in $targets) {
  try {
    Set-AuthenticodeSignature `
      -FilePath $target `
      -Certificate $cert `
      -HashAlgorithm SHA256 `
      -TimestampServer 'http://timestamp.digicert.com' | Out-Null
  } catch {
    Write-Output "Timestamp failed; signing without timestamp: $target"
    Set-AuthenticodeSignature -FilePath $target -Certificate $cert -HashAlgorithm SHA256 | Out-Null
  }
  $check = Get-AuthenticodeSignature -FilePath $target
  Write-Output ("FILE=" + $target)
  Write-Output ("STATUS=" + $check.Status)
  Write-Output ("MESSAGE=" + $check.StatusMessage)
}

Write-Output ("CERT_THUMBPRINT=" + $cert.Thumbprint)
Write-Output ("CERT_PUBLIC=" + $cerPath)
Write-Output 'Note: this is not a publicly trusted certificate; other machines must trust the CER manually.'
