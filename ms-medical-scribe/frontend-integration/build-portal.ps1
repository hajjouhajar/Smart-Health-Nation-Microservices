$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
if (!(Test-Path 'target/local-preview/node_modules/esbuild')) {
    & npm.cmd install --prefix target/local-preview --no-audit --no-fund --package-lock=false react react-dom esbuild
    if ($LASTEXITCODE -ne 0) { throw 'Installation des dependances impossible' }
}
& node frontend-integration/build-portal.cjs
if ($LASTEXITCODE -ne 0) { throw 'Compilation de l integration impossible' }
