# Losslessly gzips every .dcm in a case folder, checks the copies, uploads them to R2,
# then uploads manifest.json last. The originals on this computer are not changed.
param(
  [Parameter(Mandatory)][string]$CaseFolder,   # local folder holding ct, seg, segs, manifest.json
  [Parameter(Mandatory)][string]$Dest,         # rclone destination, e.g. r2:my-bucket/ct002
  [switch]$SkipManifest                        # leave the online manifest.json as it is
)
$ErrorActionPreference = 'Stop'
$Dest = $Dest.TrimEnd('/')

$case = (Resolve-Path $CaseFolder).Path.TrimEnd('\')
$files = @(Get-ChildItem $case -Recurse -File -Filter *.dcm)
if (-not $files.Count) { throw "No .dcm files found under $case" }
if (-not $SkipManifest -and -not (Test-Path "$case\manifest.json")) {
  throw "manifest.json not found in $case. Run tools\make_manifest.py first, or add -SkipManifest."
}

function Get-StreamHash($stream) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash($stream)) } finally { $sha.Dispose() }
}

$temp = Join-Path $env:TEMP ("gz-" + [guid]::NewGuid())
$before = 0; $after = 0
foreach ($f in $files) {
  $target = Join-Path $temp $f.FullName.Substring($case.Length + 1)
  New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
  $source = [IO.File]::OpenRead($f.FullName)
  $gzip = [IO.Compression.GZipStream]::new([IO.File]::Create($target), [IO.Compression.CompressionLevel]::Optimal)
  $source.CopyTo($gzip)
  $gzip.Dispose(); $source.Dispose()

  # Proof of losslessness: unpacking the copy must give back exactly the original bytes
  $orig = [IO.File]::OpenRead($f.FullName); $hashBefore = Get-StreamHash $orig; $orig.Dispose()
  $check = [IO.Compression.GZipStream]::new([IO.File]::OpenRead($target), [IO.Compression.CompressionMode]::Decompress)
  $hashAfter = Get-StreamHash $check; $check.Dispose()
  if ($hashBefore -ne $hashAfter) { throw "Compression check failed for $($f.Name). Nothing was uploaded." }

  $before += $f.Length
  $after += (Get-Item $target).Length
}
"{0} files checked: {1:N1} MB -> {2:N1} MB" -f $files.Count, ($before / 1MB), ($after / 1MB)

# Slices and segmentations: cached for one day, so a file you replace is picked up within a day
rclone copy $temp $Dest `
  --header-upload "Content-Encoding: gzip" `
  --header-upload "Content-Type: application/dicom" `
  --header-upload "Cache-Control: public, max-age=86400" `
  --ignore-times --s3-no-check-bucket --progress
if ($LASTEXITCODE -ne 0) { throw "rclone failed. Compressed copies are still in $temp" }

# The manifest goes last, so it never points at files that are not there yet. Never cached.
if (-not $SkipManifest) {
  rclone copyto "$case\manifest.json" "$Dest/manifest.json" `
    --header-upload "Content-Type: application/json" `
    --header-upload "Cache-Control: no-cache" `
    --ignore-times --s3-no-check-bucket
  if ($LASTEXITCODE -ne 0) { throw "Uploading manifest.json failed. Compressed copies are still in $temp" }
}

Remove-Item $temp -Recurse -Force
"Done."
