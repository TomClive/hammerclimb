#!/usr/bin/env bash
# One-time droplet setup for Hammerclimb (Ubuntu/Debian).
# Run as root on the droplet:  bash setup-droplet.sh
set -euo pipefail

# Install nginx only if it isn't already there — never disturb an existing setup
if ! command -v nginx >/dev/null; then
  apt-get update
  apt-get install -y nginx
fi

mkdir -p /var/www/hammerclimb

# Site config (shipped alongside this script by deploy.ps1).
# Adds a new vhost only; existing sites are left untouched.
cp "$(dirname "$0")/nginx-hammerclimb.conf" /etc/nginx/sites-available/hammerclimb
ln -sf /etc/nginx/sites-available/hammerclimb /etc/nginx/sites-enabled/hammerclimb

nginx -t
systemctl reload nginx

# Open the firewall if ufw is active
if ufw status | grep -q "Status: active"; then
  ufw allow 'Nginx Full'
fi

echo "Done. Hammerclimb will be served from /var/www/hammerclimb"
echo "For HTTPS once DNS resolves: certbot --nginx -d hammerclimb.tomlikesrobots.com"
