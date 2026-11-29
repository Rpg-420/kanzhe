#!/usr/bin/env bash
set -euo pipefail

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

read -r -p "ایمیل اولین ادمین (اختیاری): " ADMIN_EMAIL

PG_PASS="$(openssl rand -hex 16 2>/dev/null || head -c 32 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 24)"
JWT_SECRET="$(openssl rand -hex 32 2>/dev/null || head -c 48 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 48)"

echo "[2/4] ساخت فایل .env با رمزهای امن تصادفی..."
cat > .env <<EOF
POSTGRES_USER=harmoniq
POSTGRES_PASSWORD=${PG_PASS}
POSTGRES_DB=jamiomusic
DATABASE_URL=postgresql://harmoniq:${PG_PASS}@postgres:5432/jamiomusic?schema=public
JWT_SECRET=${JWT_SECRET}
PORT=4001
CORS_ORIGINS=https://${DOMAIN},http://${DOMAIN},http://localhost:3100
NEXT_PUBLIC_API_URL=https://${DOMAIN}
ADMIN_BOOTSTRAP_EMAIL=${ADMIN_EMAIL}
EOF

if [ "${DOMAIN}" != "localhost" ] && [ -f deploy/Caddyfile ]; then
  echo "[3/4] تنظیم دامنه ${DOMAIN} در deploy/Caddyfile..."
  sed -i "s|localhost|${DOMAIN}|g" deploy/Caddyfile || true
else
  echo "[3/4] حالت لوکال (localhost) بدون تغییر Caddyfile."
fi

echo "[4/4] بیلد و اجرای سرویس‌ها با Docker Compose..."
docker compose up -d --build
docker compose exec -T api npx prisma migrate deploy --schema apps/api/prisma/schema.prisma || true

echo ""
echo "✅ نصب با موفقیت انجام شد!"
echo "🌐 آدرس وب: https://${DOMAIN}"
echo "🔧 برای بررسی وضعیت: docker compose ps"
