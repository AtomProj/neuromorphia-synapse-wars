# Развёртывание NEURONS (Нейронс) на российском VPS и домене `motomov.ru`

Игра полностью очищена от зависимостей Google / Firebase и работает автономно на вашем российском сервере:
- **БД:** PostgreSQL 16 (`pgvector/pgvector:pg16` — та же самая БД, что использует **Neuromorphia**) или встроенный SQLite (Node 22) для мгновенного запуска без Docker.
- **Авторизация:** **Почта** (Email + пароль сразу из коробки + 6-значные OTP-коды через SMTP) и **мессенджер MAX** (бот-диплинк / Webhook + автоматический вход в MAX Mini App через `initData` HMAC-SHA256).
- **Мультиплеер реального времени:** Server-Sent Events (SSE) поверх обычного HTTP/HTTPS (работает через любой Nginx без капризов WebSocket).

---

## Шаг 1. Настройка DNS для `motomov.ru`

В панели вашего регистратора домена (REG.RU / Timeweb / Beget и т.д.) создайте A-записи:

| Тип | Хост | Значение |
|---|---|---|
| `A` | `@` | `<IP вашего VPS>` |
| `A` | `www` | `<IP вашего VPS>` |

---

## Шаг 2. Быстрый запуск на Ubuntu 24.04 VPS (Docker — рекомендуется)

```bash
# 1. Установите Docker, Nginx и Certbot (если ещё не установлены)
sudo apt update && sudo apt install -y git nginx certbot python3-certbot-nginx curl openssl
curl -fsSL https://get.docker.com | sudo sh

# 2. Склонируйте проект в единую папку экосистемы Neuromorphia
sudo mkdir -p /opt/motomov && sudo chown "$USER:$USER" /opt/motomov
cd /opt/motomov
git clone https://github.com/AtomProj/neuromorphia-synapse-wars.git neurons
cd neurons

# 3. Запустите авто-настройку (создаст .env с криптоключами и поднимет Postgres 16 + NEURONS)
bash deploy/setup-vps.sh
```

> **Альтернатива без Docker (bare-metal Node 22 + встроенный SQLite или локальный Postgres):**
> ```bash
> npm install --omit=dev
> npm run build
> cp .env.vps.example .env   # укажите STORAGE_DRIVER=sqlite (или свой DATABASE_URL)
> sudo cp deploy/neurons.service /etc/systemd/system/neurons.service
> sudo systemctl enable --now neurons
> ```

---

## Шаг 3. Подключение Nginx и бесплатного HTTPS (Let's Encrypt)

```bash
sudo cp deploy/nginx-motomov.ru.conf /etc/nginx/sites-available/motomov.ru
sudo ln -sf /etc/nginx/sites-available/motomov.ru /etc/nginx/sites-enabled/motomov.ru
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

# Выпуск SSL-сертификата для motomov.ru и www.motomov.ru
sudo certbot --nginx -d motomov.ru -d www.motomov.ru
```

Откройте `https://motomov.ru` — игра и вход по **Почте (Email + пароль)** уже работают!

---

## Шаг 4. Подключение кодов на Почту (SMTP)

Вход по **Email + паролю** работает сразу. Чтобы дополнительно заработала вкладка **«Код на почту»** (6-значный одноразовый код), откройте `.env` и заполните блок `SMTP_*`:

- **Яндекс 360 / Яндекс.Почта:** `SMTP_HOST=smtp.yandex.ru`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=you@yandex.ru`, `SMTP_PASS=<пароль приложения>`
- **Mail.ru:** `SMTP_HOST=smtp.mail.ru`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=you@mail.ru`, `SMTP_PASS=<пароль для внешнего приложения>`
- **Почта домена `motomov.ru`:** укажите SMTP вашего хостинга (`noreply@motomov.ru`) и добавьте SPF/DKIM в DNS.

Перезапустите контейнер:
```bash
docker compose -f deploy/docker-compose.vps.yml --env-file .env up -d
```

---

## Шаг 5. Подключение входа через мессенджер MAX (`max.ru`)

Поддерживаются **оба** официальных сценария MAX:
1. **Вход с сайта `motomov.ru` через чат-бота MAX** (пользователь жмёт «Войти через MAX» → открывается бот `https://max.ru/<бот>?start=login_...` → бот мгновенно подтверждает вход в браузере).
2. **Бесшовный вход в MAX Мини-Приложении** (автоматическая проверка `window.WebApp.initData` по официальному HMAC-SHA256 алгоритму `dev.max.ru/docs/webapps/validation/`).

### Настройка бота MAX:
1. Создайте чат-бота в кабинете [MAX для партнёров (`dev.max.ru`)](https://dev.max.ru) *(требуется верифицированный профиль юрлица / ИП / самозанятого РФ и HTTPS-домен — `https://motomov.ru` подходит)*.
2. Впишите в `.env`:
   ```env
   MAX_BOT_TOKEN=ваш_токен_бота_из_dev_max_ru
   MAX_BOT_USERNAME=ник_бота_без_собаки
   MAX_WEBHOOK_SECRET=случайный_секрет_из_.env
   MAX_API_BASE=https://platform-api2.max.ru
   ```
3. Перезапустите контейнер (`docker compose -f deploy/docker-compose.vps.yml --env-file .env up -d`).
4. Подпишите бота на Webhook (по официальной спецификации `platform-api2.max.ru`, токен передаётся в заголовке `Authorization` без префикса `Bearer`):
   ```bash
   source .env
   curl -X POST "https://platform-api2.max.ru/subscriptions" \
     -H "Authorization: ${MAX_BOT_TOKEN}" \
     -H "Content-Type: application/json" \
     -d "{
       \"url\": \"${PUBLIC_URL}/api/auth/max/webhook\",
       \"update_types\": [\"bot_started\", \"message_created\"],
       \"secret\": \"${MAX_WEBHOOK_SECRET}\"
     }"
   ```
   > **Примечание про сертификат Минцифры:** на Ubuntu-сервере для исходящих запросов к `platform-api2.max.ru` при необходимости добавьте корневой сертификат Минцифры РФ в доверенные CA (`NODE_EXTRA_CA_CERTS`).
   > Для отладки без HTTPS-вебхука можно временно включить `MAX_POLLING=true` в `.env`.

---

## Шаг 6. Объединение с проектом Neuromorphia на `motomov.ru`

Архитектура **NEURONS** уже полностью готова к объединению с **Neuromorphia** (`Python + FastAPI + PostgreSQL 16 pgvector`):

1. **Единая база PostgreSQL 16 (`pgvector/pgvector:pg16`):**
   - Все таблицы NEURONS имеют префикс `neurons_*` (`neurons_users`, `neurons_profiles`, `neurons_rooms`, `neurons_turns`, `neurons_matches` и т.д.) и **не конфликтуют** с таблицами Neuromorphia (`participants`, `story_chains`, `echo_capsules`).
   - В таблице `neurons_users` уже есть колонка `neuromorph_participant_id` для прямой привязки игрока к участнику Neuromorphia.
   - `backend/sqlStore.js` автоматически понимает URL формата `postgresql+asyncpg://...` из `.env` Neuromorphia!
2. **Единый домен `motomov.ru` (`/` + `/neurons`):**
   - В `.env` NEURONS поставьте `BASE_PATH=/neurons` и `PUBLIC_URL=https://motomov.ru/neurons`.
   - В `deploy/nginx-motomov.ru.conf` переключитесь с `Mode A` на `Mode B` (`/` → FastAPI `:8000`, `/neurons/` → NEURONS `:8080`).
   - Готовый общий docker-compose лежит в `deploy/docker-compose.neuromorphia.yml`.
3. **Единый вход (SSO) без отдельного Auth-сервиса:**
   - NEURONS ставит `HttpOnly` cookie `neuromorphia_session` на `Path=/` в формате `v1.<base64url(json)>.<base64url(hmac_sha256)>`.
   - FastAPI в Neuromorphia может проверять эту же cookie с тем же `SESSION_SECRET` за 10 строк стандартного Python (`hmac`, `hashlib`, `base64`), получая единый аккаунт на всём `motomov.ru`!
