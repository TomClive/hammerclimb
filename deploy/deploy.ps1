# Deploy Hammerclimb to the DigitalOcean droplet over SSH.
#
#   .\deploy\deploy.ps1                        # deploy to the shared droplet
#   .\deploy\deploy.ps1 -Setup                 # first time: also installs the nginx vhost
#
# Requires: the SSH key (~/.ssh/id_ed25519) added to the droplet's authorized_keys.
param(
    [string]$DropletHost = '159.65.89.249',
    [string]$User = 'root',
    [string]$Dest = '/var/www/hammerclimb',
    [switch]$Setup
)

$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$tarball = Join-Path $env:TEMP 'hammerclimb-deploy.tar.gz'

Write-Host "Packing site..." -ForegroundColor Cyan
if (Test-Path $tarball) { Remove-Item $tarball -Force }
tar.exe -czf $tarball -C $project `
    --exclude './.git' --exclude './.claude' --exclude './node_modules' .
if ($LASTEXITCODE -ne 0) { throw "tar failed" }
$sizeMb = [Math]::Round((Get-Item $tarball).Length / 1MB, 1)
Write-Host "Uploading $sizeMb MB to $User@${DropletHost}..." -ForegroundColor Cyan

scp $tarball "$User@${DropletHost}:/tmp/hammerclimb-deploy.tar.gz"
if ($LASTEXITCODE -ne 0) { throw "scp failed" }

if ($Setup) {
    Write-Host "Running one-time server setup..." -ForegroundColor Cyan
    ssh "$User@$DropletHost" "mkdir -p $Dest && tar -xzf /tmp/hammerclimb-deploy.tar.gz -C $Dest && find $Dest/server $Dest/deploy -type f -exec sed -i 's/\r$//' {} + && bash $Dest/deploy/setup-droplet.sh"
} else {
    ssh "$User@$DropletHost" "mkdir -p $Dest && tar -xzf /tmp/hammerclimb-deploy.tar.gz -C $Dest && rm /tmp/hammerclimb-deploy.tar.gz && find $Dest/server $Dest/deploy -type f -exec sed -i 's/\r$//' {} + && if systemctl is-enabled hammerclimb-api >/dev/null 2>&1; then systemctl restart hammerclimb-api; fi"
}
if ($LASTEXITCODE -ne 0) { throw "remote install failed" }

Remove-Item $tarball -Force
Write-Host "Deployed. Visit http://$DropletHost/ (vhost: hammerclimb.tomlikesrobots.com)" -ForegroundColor Green
