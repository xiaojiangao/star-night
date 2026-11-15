param(
  [string]$ReleaseDir = (Join-Path $PSScriptRoot '..\release'),
  [string]$ExpectedThumbprint = '',
  [string]$JsonPath = '',
  [int]$Sequence = 1,
  [string]$PublishedAt = (Get-Date).ToUniversalTime().ToString('o'),
  [string]$ExpiresAt = (Get-Date).ToUniversalTime().AddDays(30).ToString('o'),
  [string]$MinCurrentVersion = '0.0.0',
  [ValidateSet('additive', 'breaking')]
  [string]$SchemaStrategy = 'additive',
  [bool]$RollbackReadable = $true
)

$ErrorActionPreference = 'Stop'
$ReleaseDir = (Resolve-Path $ReleaseDir).Path

$artifacts = @(Get-ChildItem $ReleaseDir -File |
  Where-Object { $_.Name -match '^StartNight-.*\.(exe|msi)$' } |
  Sort-Object Name)

if (-not $artifacts.Count) {
  throw "No release artifacts found in $ReleaseDir"
}

$results = @()
$failed = 0
foreach ($file in $artifacts) {
  $hash = Get-FileHash -Path $file.FullName -Algorithm SHA256
  $signature = Get-AuthenticodeSignature -FilePath $file.FullName
  $signer = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '' }
  $thumbprint = if ($signature.SignerCertificate) { $signature.SignerCertificate.Thumbprint } else { '' }
  $ok = $signature.Status -eq 'Valid'

  if ($ExpectedThumbprint -and $thumbprint -ne $ExpectedThumbprint) {
    $ok = $false
    $signatureStatus = "THUMBPRINT_MISMATCH (expected $ExpectedThumbprint)"
  } else {
    $signatureStatus = $signature.Status.ToString()
  }

  if (-not $ok) { $failed += 1 }

  $results += [ordered]@{
    name = $file.Name
    bytes = $file.Length
    sha256 = $hash.Hash
    signature = $signatureStatus
    signer = $signer
    thumbprint = $thumbprint
    ok = $ok
  }

  Write-Output ("FILE=" + $file.Name)
  Write-Output ("SHA256=" + $hash.Hash)
  Write-Output ("SIGNATURE=" + $signatureStatus)
  Write-Output ("SIGNER=" + $signer)
  Write-Output ("THUMBPRINT=" + $thumbprint)
  Write-Output ("OK=" + $ok)
  Write-Output ''
}

if ($JsonPath) {
  $package = Get-Content (Join-Path $PSScriptRoot '..\package.json') -Raw | ConvertFrom-Json
  $dbFile = Join-Path $PSScriptRoot '..\src\core\db.js'
  $dbUrl = ([System.Uri]$dbFile).AbsoluteUri
  $schemaVersion = [int](& node --no-warnings -e "import(process.argv[1]).then(m=>process.stdout.write(String(m.SCHEMA_VERSION)))" $dbUrl)
  $manifest = [ordered]@{
    schemaVersion = 1
    product = 'StartNight'
    version = $package.version
    sequence = $Sequence
    publishedAt = $PublishedAt
    expiresAt = $ExpiresAt
    minCurrentVersion = $MinCurrentVersion
    generatedAt = (Get-Date).ToString('o')
    expectedThumbprint = $ExpectedThumbprint
    schemaCompatibility = [ordered]@{
      minCurrent = 0
      maxCurrent = $schemaVersion
      expectedSchemaVersion = $schemaVersion
      strategy = $SchemaStrategy
      rollbackReadable = $RollbackReadable
    }
    artifacts = $results
    allVerified = ($failed -eq 0)
  }
  $json = $manifest | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText(
    [System.IO.Path]::GetFullPath($JsonPath),
    $json,
    (New-Object System.Text.UTF8Encoding($false))
  )
  Write-Output ("MANIFEST=" + $JsonPath)
}

if ($failed -gt 0) {
  throw "$failed artifact(s) failed signature verification"
}

Write-Output 'ALL_ARTIFACTS_VERIFIED'
