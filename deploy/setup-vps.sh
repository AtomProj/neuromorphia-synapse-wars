#!/usr/bin/env bash
# ============================================================================
# NEUROMORPHIA · NEURONS — Быстрый запуск на российском VPS (motomov.ru)
# Запуск из корня репозитория:  bash deploy/setup-vps.sh
# ============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== NEUROMORPHIA · NEURONS (motomov.ru) — Подготовка VPS ==="

if ! command -v docker >/dev/null 2>&1; then
  echo "[!] Docker не найден. Установите Docker Engine + docker compose plugin:"
  echo "    curl -fsSL https://get.docker.com | sudo sh"
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.vps.example .env
  RAND_SECRET="$(openssl rand -hex 32)"
  RAND_DB_PASS="$(openssl rand -hex 18)"
  RAND_MAX_SEC="$(openssl rand -hex 20)"
  sed -i "s|CHANGE_ME_GENERATE_WITH_OPENSSL_RAND_HEX_32|${RAND_SECRET}|g" .env
  sed -i "s|CHANGE_ME_STRONG_DB_PASS|${RAND_DB_PASS}|g" .env
  sed -i "s|CHANGE_ME_MAX_WEBHOOK_SECRET|${RAND_MAX_SEC}|g" .env
  chmod 600 .env
  echo "[+] Создан .env со случайными криптостойкими ключами SESSION_SECRET / POSTGRES_PASSWORD / MAX_WEBHOOK_SECRET."
  echo "    При необходимости допишите SMTP_* (для кодов на почту) и MAX_BOT_TOKEN / MAX_BOT_USERNAME в .env."
else
  echo "[=] Используется существующий файл .env."
fi

echo "[*] Сборка и запуск контейнеров PostgreSQL 16 (pgvector) + NEURONS..."
docker compose -f deploy/docker-compose.vps.yml --env-file .env up -d --build

echo "[*] Ожидание готовности сервера на http://127.0.0.1:8080/api/health ..."
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8080/api/health >/dev/null 2>&1; then
    echo ""
    echo "[OK] NEURONS запущен и отвечает!"
    curl -fsS http://127.0.0.1:8080/api/health
    echo ""
    echo "Дальше настройте Nginx + SSL для motomov.ru (см. DEPLOY_RU_VPS.md):"
    echo "  sudo cp deploy/nginx-motomov.ru.conf /etc/nginx/sites-available/motomov.ru"
    echo "  sudo ln -sf /etc/nginx/sites-available/motomov.ru /etc/nginx/sites-enabled/motomov.ru"
    echo "  sudo nginx -t && sudo systemctl reload nginx"
    echo "  sudo certbot --nginx -d motomov.ru -d www.motomov.ru"
    exit 0
  fi
  sleep 1
done

echo "[!] Сервер не ответил за 20 секунд. Проверьте логи: docker logs neuromorphia_neurons"
exit 1
