# Build all payloads/*.c into Thumb binaries loaded at 0x86370000.
# Usage: pwsh -File payloads/build.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$localGcc = Join-Path $root 'tools\armgcc\xpack-arm-none-eabi-gcc-15.2.1-1.1\bin\arm-none-eabi-gcc.exe'
$localObj = Join-Path $root 'tools\armgcc\xpack-arm-none-eabi-gcc-15.2.1-1.1\bin\arm-none-eabi-objcopy.exe'

if (Test-Path $localGcc) {
    $gcc = $localGcc
    $objcopy = $localObj
} else {
    $gccCmd = Get-Command arm-none-eabi-gcc -ErrorAction SilentlyContinue
    $objCmd = Get-Command arm-none-eabi-objcopy -ErrorAction SilentlyContinue
    if (-not $gccCmd -or -not $objCmd) {
        throw "ARM GCC toolchain not found at $localGcc or in PATH (install xPack arm-none-eabi-gcc)."
    }
    $gcc = $gccCmd.Source
    $objcopy = $objCmd.Source
}

# gcc needs a writable temp dir
$env:TMP = Join-Path $root '.tmp'
$env:TEMP = $env:TMP
New-Item -ItemType Directory -Force -Path $env:TMP | Out-Null

$ldScript = Join-Path $PSScriptRoot 's5_ram.ld'
$flags = @('-mcpu=cortex-a7','-mthumb','-O2','-nostdlib','-ffreestanding','-fno-builtin',
           '-fno-stack-protector',"-T$ldScript")

Get-ChildItem $PSScriptRoot -Filter *.c | ForEach-Object {
    $name = $_.BaseName
    $elf = Join-Path $PSScriptRoot "$name.elf"
    $bin = Join-Path $PSScriptRoot "$name.bin"
    & $gcc @flags -o $elf $_.FullName
    if ($LASTEXITCODE -ne 0) { throw "compile failed: $name" }
    & $objcopy -O binary $elf $bin
    if ($LASTEXITCODE -ne 0) { throw "objcopy failed: $name" }
    $len = (Get-Item $bin).Length
    Write-Host ("{0,-24} {1,6} bytes" -f $name, $len)
    if ($len -gt 0x40000) { throw "$name exceeds the 256 KiB program area" }
}
