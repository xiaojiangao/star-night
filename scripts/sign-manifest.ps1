param(
  [Parameter(Mandatory = $true)]
  [string]$ManifestPath,
  [Parameter(Mandatory = $true)]
  [string]$SignaturePath,
  [string]$Subject = 'CN=StartNight Dev, O=StartNight, C=CN'
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path $ManifestPath)) { throw "Manifest not found: $ManifestPath" }

$cert = Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.Subject -eq $Subject -and $_.HasPrivateKey } |
  Sort-Object NotAfter -Descending |
  Select-Object -First 1

if (-not $cert) { throw "Code-signing certificate not found: $Subject" }
$rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
if (-not $rsa) { throw 'Certificate has no RSA private key' }

$bytes = [System.IO.File]::ReadAllBytes((Resolve-Path $ManifestPath))
$signature = $rsa.SignData(
  $bytes,
  [System.Security.Cryptography.HashAlgorithmName]::SHA256,
  [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
)
$resolvedSignature = [System.IO.Path]::GetFullPath($SignaturePath)
[System.IO.File]::WriteAllBytes($resolvedSignature, $signature)
Write-Output ("SIGNATURE=" + $resolvedSignature)
Write-Output ("CERT_THUMBPRINT=" + $cert.Thumbprint)
Write-Output ("CERT_SUBJECT=" + $cert.Subject)
