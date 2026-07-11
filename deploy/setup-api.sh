#!/usr/bin/env bash
# One-time API setup on the droplet: node, systemd service, nginx /api/ proxy.
# Run as root: bash /var/www/hammerclimb/deploy/setup-api.sh
set -euo pipefail

if ! command -v node >/dev/null; then
  apt-get update
  apt-get install -y nodejs
fi
node -v

mkdir -p /var/lib/hammerclimb
chown www-data:www-data /var/lib/hammerclimb

# Level designer secret. Drop a template if none exists; the owner fills it in.
if [ ! -f /etc/hammerclimb.env ]; then
  cat > /etc/hammerclimb.env <<'EOF'
# Set a long random secret to enable the level designer's save endpoint,
# then: systemctl restart hammerclimb-api
# Leave it unset/commented to keep online editing disabled.
#HAMMERCLIMB_EDIT_KEY=change-me-to-a-long-random-secret
EOF
  chmod 600 /etc/hammerclimb.env
fi

cp /var/www/hammerclimb/server/hammerclimb-api.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now hammerclimb-api
sleep 1
systemctl is-active hammerclimb-api

# Add /api/ proxy to the hammerclimb vhost (idempotent; backs up first).
VHOST=/etc/nginx/sites-available/hammerclimb
if ! grep -q 'location /api/' "$VHOST"; then
  cp "$VHOST" "$VHOST.bak-$(date +%s)"
  # Insert before the first "location / {".
  sed -i '0,/location \/ {/s//location \/api\/ {\n        proxy_pass http:\/\/127.0.0.1:3018;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n\n    location \/ {/' "$VHOST"
fi
nginx -t
systemctl reload nginx

curl -s http://127.0.0.1:3018/api/stats && echo " <- api responding"

echo
echo "Level designer: to enable online saving, put a strong secret in"
echo "  /etc/hammerclimb.env  as  HAMMERCLIMB_EDIT_KEY=...  then"
echo "  systemctl restart hammerclimb-api"
echo "The designer lives at /designer.html and is useless without that key."
