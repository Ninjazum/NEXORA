# NEXORA на VPS — работа 24/7

NEXORA работи на твоя компютър. За да върви денонощно (Autopilot, Strategy Runner, webhooks, реклами) без компютърът да е включен, я качваш на VPS. Отвън се влиза **само през HTTPS**, с **парола + 2FA**.

## Какво ти трябва

| | Препоръка | Цена |
|---|---|---|
| VPS | Linux (Ubuntu 24.04), 2 vCPU, 4 GB RAM, 40 GB диск — напр. Hetzner CX22, DigitalOcean, Contabo | ~4–8 €/месец |
| Домейн | поддомейн, напр. `nexora.твоят-домейн.com` → DNS **A запис** към IP-то на VPS-а | имаш или ~10 €/година |
| Телефон | приложение за 2FA: Google/Microsoft Authenticator, Authy или 1Password | безплатно |

MetaTrader 5 остава на компютъра ти (или на Windows VPS) — EA-то се свързва с NEXORA по интернет.

## 1. Пренеси данните от компютъра (по желание)

Ако искаш VPS-ът да започне с твоите стратегии, продукти, магазини и ключове:

```powershell
npm run backup -- --with-key
```

Това създава папка `backups\nexora-…-migration` **с master key-а** (ключът, с който са криптирани токените). Пренеси я само по сигурен канал (`scp`), не по имейл/чат, и я изтрий после.

## 2. Сървърът (Docker — препоръчително)

```bash
# на VPS-а, като root
apt update && apt install -y docker.io docker-compose-v2 git
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable
mkdir -p /opt/nexora && cd /opt/nexora
# качи папката NEXORA тук (scp -r / git clone)
cp .env.production.example .env && nano .env      # NEXORA_DOMAIN, ключове
mkdir -p volumes/{data,backups,keys} && chown -R 1000:1000 volumes
```

Ако пренасяш данни от стъпка 1:

```bash
docker compose run --rm -v /път/до/nexora-…-migration:/restore nexora node scripts/restore.mjs /restore
```

Старт:

```bash
docker compose up -d --build
docker compose logs nexora | grep "setup токен"     # само при нова инсталация
```

Отвори `https://nexora.твоят-домейн.com`:
- **нова инсталация:** setup токенът от лога + нова парола → сканирай/въведи 2FA ключа → код от телефона;
- **пренесени данни:** старата парола → включване на 2FA (задължително отдалечено).

Без Docker: `deploy/nexora.service` (systemd) + Caddy от официалното хранилище с `reverse_proxy 127.0.0.1:7777`.

## 3. Пренасочи интеграциите към новия адрес

| Интеграция | Какво да смениш |
|---|---|
| MetaTrader 5 | EA Inputs › `NexoraUrl` = `https://nexora.твоят-домейн.com`; Tools › Options › Expert Advisors › WebRequest → добави същия адрес |
| TradingView | Webhook URL = `https://…/api/webhook/tradingview` (тунелът вече не трябва) |
| Shopify webhooks | Поръчки › Изпълнение › РЕГИСТРИРАЙ с публичния адрес |
| Support вход | Поръчки › Support Inbox › адресът започва с публичния домейн |
| Telegram / Discord | без промяна — ботовете се свързват навън |

## 4. Наблюдение и поддръжка

- **Uptime:** направи безплатна проверка в healthchecks.io и сложи ping адреса в `NEXORA_HEARTBEAT_URL`. Ако NEXORA спре, получаваш имейл/push.
- **Известия:** при всеки старт NEXORA пише в Telegram/Discord; ако предишното спиране е било срив, казва го.
- **Backups:** всеки ден в 03:30 в `volumes/backups` (пазят се 14). Сваляй ги периодично и извън сървъра (`scp`). Master key-ът (`volumes/keys/master.key`) пази на друго място — без него криптираните токени не се четат.
- **Обновяване:** качи новата версия → `docker compose up -d --build`. Спирането е чисто: текущите задачи се довършват, базата се записва.
- **Логове:** `docker compose logs -f nexora`.

## Защити в отдалечен режим

- Таблото отговаря само на твоя домейн и само през HTTPS; всички други адреси виждат само webhooks и MT5 (те се удостоверяват сами — HMAC/токени).
- Парола + 2FA (код важи веднъж), ограничение на опитите за вход по IP, Secure/HttpOnly/SameSite бисквитки, изход от всички други сесии с един клик.
- CSP, HSTS, X-Frame-Options и др. заглавки.
- По желание: `NEXORA_ALLOW_IPS` — таблото се отваря само от твоите IP адреси.
- Нова инсталация не може да бъде „заета“ от чужд: първата настройка иска токен от лога на сървъра.
- Реалната търговия остава блокирана и на VPS.

## Защо SQLite, а не PostgreSQL/Redis

NEXORA е за един човек: SQLite в WAL режим дава транзакции, идемпотентност и опашка с recovery без отделни сървъри, а backup-ът е един файл. PostgreSQL/Redis имат смисъл при много потребители или няколко инстанции — слоят за данни е изолиран (`server/core/db.js`, `queue.js`), така че преминаването е възможно, когато стане нужда.
