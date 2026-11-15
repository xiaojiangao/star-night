const { execFileSync } = require('node:child_process');

const SIGNATURE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$target = $env:STARTNIGHT_SIGN_PATH
$subject = $env:STARTNIGHT_SIGN_SUBJECT
$cert = Get-ChildItem Cert:\\CurrentUser\\My |
  Where-Object { $_.Subject -eq $subject -and $_.HasPrivateKey } |
  Sort-Object NotAfter -Descending |
  Select-Object -First 1
if (-not $cert) { throw "Signing certificate not found: $subject" }
try {
  Set-AuthenticodeSignature -FilePath $target -Certificate $cert -HashAlgorithm SHA256 -TimestampServer 'http://timestamp.digicert.com' | Out-Null
} catch {
  Set-AuthenticodeSignature -FilePath $target -Certificate $cert -HashAlgorithm SHA256 | Out-Null
}
$result = Get-AuthenticodeSignature -FilePath $target
if ($result.Status -ne 'Valid') {
  throw "Signature status is $($result.Status): $($result.StatusMessage)"
}
Write-Output ("SIGNED=" + $target)
Write-Output ("THUMBPRINT=" + $result.SignerCertificate.Thumbprint)
`;

/**
 * electron-builder custom signer. It avoids the downloaded signtool bundle and
 * uses the current user's certificate store directly. Enabled only when
 * STARTNIGHT_SIGN_WITH_STORE=1 so normal development builds remain unsigned.
 *
 * electron-builder calls the signer once per configured hash by default
 * (sha1+sha256); we sign only the SHA-256 pass.
 */
module.exports = async function sign(options) {
  if (process.env.STARTNIGHT_SIGN_WITH_STORE !== '1') return;
  if (options.hash && options.hash !== 'sha256') return;
  if (!/\.(exe|msi|dll)$/i.test(options.path)) return;
  const subject = process.env.STARTNIGHT_SIGN_SUBJECT
    || 'CN=StartNight Dev, O=StartNight, C=CN';
  execFileSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    SIGNATURE_SCRIPT,
  ], {
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      STARTNIGHT_SIGN_PATH: options.path,
      STARTNIGHT_SIGN_SUBJECT: subject,
    },
  });
};
