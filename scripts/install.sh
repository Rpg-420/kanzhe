#!/usr/bin/env bash
set -euo pipefail

# `curl … | bash` feeds the script itself on stdin, so `read` would consume the
# next line of this file instead of the operator's answer. Reattach to the real
# terminal when stdin is not one.
if [ ! -t 0 ] && [ -r /dev/tty ]; then exec < /dev/tty; fi

# Jamio Music — One-Line Interactive Server Installer (Linux / Docker)
# Usage: curl -fsSL https://raw.githubusercontent.com/.../scripts/install.sh | bash

echo "============================================"
echo "  🎵 Jamio Music — راه‌اندازی سریع سرور"
echo "============================================"

if ! command -v docker >/dev/null 2>&1; then
  echo "[1/4] در حال نصب Docker..."
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker || true
else
  echo "[1/4] Docker از قبل نصب است."
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "❌ Docker Compose (plugin) یافت نشد. لطفاً Docker Compose v2 را نصب کنید."
  exit 1
fi

read -r -p "دامنه یا IP سرور (پیش‌فرض: localhost): " DOMAIN_INPUT
DOMAIN="${DOMAIN_INPUT:-localhost}"

read -r -p "ایمیل اولین ادمین (الزامی برای سرور عمومی): " ADMIN_EMAIL
if [ "${DOMAIN}" != "localhost" ] && [ -z "${ADMIN_EMAIL}" ]; then
  echo "❌ برای راه‌اندازی با دامنه، وارد کردن ADMIN_BOOTSTRAP_EMAIL الزامی است."
  exit 1
fi

PG_PASS="$(openssl rand -hex 16 2>/dev/null || head -c 32 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 24)"
SECRET_KEY="$(openssl rand -base64 32 2>/dev/null || head -c 48 /dev/urandom | base64)"

echo "[2/4] ساخت فایل .env با رمزهای امن..."
cat > .env <<EOF
DOMAIN=${DOMAIN}
POSTGRES_PASSWORD=${PG_PASS}
JAMIO_SECRET_KEY=${SECRET_KEY}
DATABASE_URL=postgresql://jamio:${PG_PASS}@postgres:5432/jamiomusic?schema=public
CORS_ORIGINS=https://${DOMAIN},http://${DOMAIN},http://localhost:3000,http://localhost:3100
NEXT_PUBLIC_API_URL=https://${DOMAIN}
ADMIN_BOOTSTRAP_EMAIL=${ADMIN_EMAIL}
EOF

echo "[3/4] پیکربندی دامنه (${DOMAIN}) از طریق متغیر DOMAIN برای Caddyfile آماده است."

echo "[4/4] بیلد و اجرای سرویس‌ها با Docker Compose..."
if [ "${DOMAIN}" = "localhost" ]; then
  docker compose up -d --build
  URL_HINT="http://localhost:3000"
else
  docker compose -f docker-compose.remote.yml up -d --build
  URL_HINT="https://${DOMAIN}"
fi

echo ""
echo "✅ نصب با موفقیت انجام شد!"
echo "🌐 آدرس وب: ${URL_HINT}"
echo "🔧 برای بررسی وضعیت: docker compose ps"
