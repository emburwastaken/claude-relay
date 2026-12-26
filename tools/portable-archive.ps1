param([Parameter(Mandatory=$true)][string]$Source, [Parameter(Mandatory=$true)][string]$Destination)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$root = (Resolve-Path -LiteralPath $Source).Path
$archive = [IO.Compression.ZipFile]::Open($Destination, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($file in Get-ChildItem -LiteralPath $root -Recurse -File) {
        # ZIP paths use forward slashes, including when built on Windows.
        $relative = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, "Claude Relay/$relative", [IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
} finally { $archive.Dispose() }
$verify = Join-Path (Split-Path $root) 'verify'
[IO.Compression.ZipFile]::ExtractToDirectory($Destination, $verify)
function FileHash([string]$filePath) {
    $stream = [IO.File]::OpenRead($filePath)
    $hash = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($hash.ComputeHash($stream)) }
    finally { $stream.Dispose(); $hash.Dispose() }
}
foreach ($file in Get-ChildItem -LiteralPath $root -Recurse -File) {
    $relative = $file.FullName.Substring($root.Length + 1)
    $extracted = Join-Path "$verify\Claude Relay" $relative
    if ((FileHash $file.FullName) -ne (FileHash $extracted)) {
        throw "ZIP verification failed: $relative"
    }
}
Write-Host 'ZIP extracted successfully; every file matches the source.'
