# Локальная разработка

## Быстрый старт

### 1. Клонировать репозиторий

```bash
git clone https://github.com/your-username/telegram-support-bot.git
cd telegram-support-bot
```

### 2. Создать файл окружения

```bash
cp .env.example .env
```

Отредактировать `.env`:
```env
BOT_TOKEN=ваш_токен_от_botfather
SUPPORT_GROUP_ID=-100xxxxxxxxxx
# Локально Telegram не достучится до webhook — бот опрашивает его сам
BOT_UPDATES_MODE=polling
```

Бота приложение берёт из базы, а не из `BOT_TOKEN`: после первого запуска (когда миграции создадут таблицы) перенесите бота из `.env` в проект №1 командой `pnpm run build && pnpm run migrate:env-to-project`. В режиме `polling` в базе должна быть ровно одна связка с ботом — иначе запуск остановится. Опрос снимает webhook этого бота, поэтому не берите для разработки токен боевого бота.

См. [telegram-setup.md](./telegram-setup.md) для получения этих значений.

### 3. Запустить сервисы

```bash
docker compose up -d
```

Это запустит:
- PostgreSQL на порту `5433`
- Redis на порту `6380`
- Бот в режиме разработки
- **Миграции БД применятся автоматически**

### 4. Проверить работу

Отправьте `/start` боту в Telegram.

Логи:
```bash
docker compose logs -f app
```

---

## Режимы запуска

### Полный стек в Docker (рекомендуется для старта)

Всё в контейнерах — бот, БД, Redis:

```bash
docker compose up -d
```

> `docker-compose.override.yml` подхватывается автоматически

### Только инфраструктура (для активной разработки)

БД и Redis в Docker, бот на хосте с hot-reload:

```bash
# 1. Запустить только БД и Redis
docker compose up -d postgres redis

# 2. На хосте (в терминале проекта)
pnpm install
pnpm run db:migrate   # первый раз или после новых миграций
pnpm run dev          # бот с hot-reload
```

Преимущество: изменения в коде применяются мгновенно без пересборки Docker.

### Production режим

Без dev-оверрайдов:

```bash
docker compose -f docker-compose.yml up -d
```

---

## Файлы окружения

| Файл | Назначение | Git |
|------|------------|-----|
| `.env.example` | Шаблон с примерами | ✅ В репозитории |
| `.env` | Реальный конфиг | ❌ Игнорируется |

---

## Порты

Используются нестандартные порты, чтобы избежать конфликтов:

| Сервис | Стандартный | В проекте |
|--------|-------------|-----------|
| PostgreSQL | 5432 | **5433** |
| Redis | 6379 | **6380** |

Если порты заняты, измените в `docker-compose.yml`:
```yaml
ports:
  - "5434:5432"  # другой порт хоста
```

И обновите `.env`:
```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5434/support_bot
```

---

## Полезные команды

```bash
# Логи бота
docker compose logs -f app

# Логи всех сервисов
docker compose logs -f

# Перезапуск бота
docker compose restart app

# Остановить всё
docker compose down

# Остановить и удалить данные
docker compose down
rm -rf .volumes

# Пересобрать образ
docker compose build --no-cache app
```

---

## Данные

Данные PostgreSQL и Redis хранятся локально в папке `.volumes/`:

```
.volumes/
├── postgres/
│   └── 18/docker/    # данные БД (подкаталог по номеру версии PostgreSQL)
└── redis/            # данные Redis
```

Папка добавлена в `.gitignore`.

Начиная с 18-й версии официальный образ PostgreSQL раскладывает данные по
подкаталогам с номером версии, поэтому в `docker-compose.yml` подключается весь
каталог `/var/lib/postgresql`, а не `/var/lib/postgresql/data`. Благодаря этому
данные разных версий лежат рядом и возможен переход через `pg_upgrade`.

### `docker compose` запускать только из корня репозитория

Пути томов в `docker-compose.yml` заданы относительно текущего каталога
(`./.volumes/postgres`), поэтому docker привязывает том к тому месту, откуда
запущена команда. Если поднять службы из рабочей копии задачи
(`.worktrees/bd-...`), том будет указывать на её каталог. Копия удаляется после
слияния задачи — и контейнер перестаёт стартовать:

```
error while creating mount source path '/run/desktop/mnt/host/m/repos/
Telegram-support-bot/.worktrees/bd-.../.volumes/postgres':
mkdir /run/desktop/mnt/host/m/repos/Telegram-support-bot/.worktrees/bd-...: file exists
```

Контейнер при этом может ещё какое-то время работать — пока его не перезапустили.
Лечится пересозданием из корня репозитория:

```bash
docker rm -f support-bot-postgres support-bot-redis
docker compose up -d postgres redis
```

Проверить привязку:

```bash
docker inspect support-bot-postgres --format '{{range .Mounts}}{{.Source}}{{end}}'
```

Путь должен вести в корень репозитория, а не в `.worktrees/`.

Если контейнер сломан, а интеграционные тесты нужны прямо сейчас, можно поднять
временную базу на свободном порту и указать её тестам напрямую — переменная
`DATABASE_URL_TEST`, заданная снаружи, используется как есть, свою базу
`globalSetup` в этом случае не создаёт:

```bash
docker run -d --name tsb-tmp-pg -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=tmp_check -p 55433:5432 postgres:18-alpine
DATABASE_URL_TEST=postgresql://postgres:postgres@localhost:55433/tmp_check \
  pnpm run test:integration
docker rm -f tsb-tmp-pg
```

---

## База данных

```bash
# Применить миграции
pnpm run db:migrate

# Открыть Prisma Studio (GUI)
pnpm run db:studio

# Сгенерировать клиент после изменения schema.prisma
pnpm run db:generate

# Сбросить БД (удалит все данные!)
pnpm exec prisma migrate reset
```

---

## Troubleshooting

### Port already in use

```
Error: listen EADDRINUSE: address already in use :::5433
```

Порт занят другим процессом. Варианты:
1. Остановить процесс: `netstat -ano | findstr :5433` → `taskkill /PID <pid> /F`
2. Изменить порт в `docker-compose.yml`

### Cannot connect to database

1. Проверьте что контейнер запущен: `docker compose ps`
2. Проверьте логи: `docker compose logs postgres`
3. Проверьте `DATABASE_URL` в `.env.local`

### Контейнер postgres бесконечно перезапускается

В журнале (`docker compose logs postgres`) видно сообщение вида
`in 18+, these Docker images are configured to store database data in a format
which is compatible with "pg_ctlcluster"` — каталог `.volumes/postgres` создан
образом старой версии (в нём лежит файл `PG_VERSION`, а не подкаталог `18`).

Автоматического перехода нет: `pg_upgrade` требует обе версии сразу. Для местной
разработки проще пересоздать базу:

```bash
docker compose down postgres
rm -rf .volumes/postgres        # локальные данные разработки будут потеряны
docker compose up -d postgres
pnpm exec prisma migrate deploy
```

Если данные нужны — сначала снять выгрузку старым образом:

```bash
docker run --rm -v "$(pwd)/.volumes/postgres:/var/lib/postgresql/data" \
  -e POSTGRES_PASSWORD=postgres --name pg-dump-tmp -d postgres:16-alpine
docker exec pg-dump-tmp pg_dumpall -U postgres > dump.sql
docker stop pg-dump-tmp
```

и после запуска новой версии залить её обратно:
`docker exec -i support-bot-postgres psql -U postgres < dump.sql`

### Bot not responding

1. Проверьте `BOT_TOKEN` — без пробелов и переносов строк
2. Проверьте логи: `docker compose logs app`
3. Убедитесь что бот не запущен где-то ещё (один токен = один инстанс)
