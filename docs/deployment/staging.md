# Пробная среда (staging)

Отдельная среда для репетиции выкатки ветки `saas` на копии боевой базы. Боевая
среда при работе с пробной не затрагивается ни в одном шаге — из боевого берётся
только выгрузка базы (`pg_dump`, чтение). Создана 2026-12-12, задача
Telegram-support-bot-9u9.10.6.

Адрес: `https://beforetheygo-stage.web.codecitadel.ru` (входит в подстановочную
запись `*.web.codecitadel.ru`; поток 443 на внешний nginx ведёт в Coolify так же,
как для боевого имени, — правка сделана вручную на `nginx.jabc.loc`).

## Ресурсы

Coolify, проект «beforetheygo.ru» (`y5k27o3j3tthyb1pt2iqqp3q`), окружение
`staging` (`djbheii7tmnz2igffh9zgmxu`), сервер `coolify-triglav`:

| Ресурс | Имя | uuid | Примечание |
|--------|-----|------|------------|
| Приложение | `beforetheygo-stage-app` | `g8tgjfmpejwakphpy7ujs9rn` | ветка `saas`, build_pack `dockerfile`, порт 3000, health `/health` |
| PostgreSQL | `beforetheygo-stage-postgresql-db` | `duxpk24ogu79ivvcc6rqr5hv` | `postgres:18-alpine`, база `support_bot`, наружу не опубликован |
| Redis | `beforetheygo-stage-redis` | `9o6vm1ijs8gphrthbw0z8en2` | `redis:7.2`, с паролем |

- Домен приложения: `https://beforetheygo-stage.web.codecitadel.ru`, автовыкатка
  выключена, выкатка по кнопке/запросу API (`instant_deploy` выключен).
- Порт на хост не проброшен, базы не опубликованы наружу — доступ только внутри
  сети docker `coolify`.
- Токены тестовых ботов, `DATABASE_URL`, `REDIS_URL` и `TOKEN_ENCRYPTION_KEY`
  пробной среды — в `connections.md`, раздел «Пробная среда» (файл в
  `.gitignore`).
- Тестовые боты: поддержки — `@MyDeepHarnessTestBot` (админ тестовой
  группы-форума), служебный — `@MyDeepHarnessSecondBot`. Владелец сервиса
  (`SERVICE_OWNER_TG_IDS`) — Telegram ID `307865745`.

Боевые ресурсы — **не трогать** (тот же проект, окружение `production`):
приложение `rbnayqt6ei1d70pac937xg4f`, PostgreSQL
`zhdyg3vfm3iz409w0nn3fdko`, Redis `sirima0rohp9l3vabn2m1t9u`.

## Как перевыкатить свежую `saas`

Coolify собирает образ сам из ветки `saas` по `Dockerfile` (GitHub Actions и
`.github/workflows/deploy.yml` не участвуют; ручной запуск `deploy.yml` запрещён
— он выкладывает боевой `:latest` и дёргает webhook боевого приложения).

1. `git push` в `origin saas`.
2. Выкатка: `POST /api/v1/deploy` c `{"uuid":"g8tgjfmpejwakphpy7ujs9rn"}`
   (в панели — кнопка Deploy у ресурса; статус —
   `GET /api/v1/deployments/{deployment_uuid}`).
3. Дождаться `finished` и `https://beforetheygo-stage.web.codecitadel.ru/health`
   с кодом 200: поле `commit` в ответе — хеш головы `saas` (при сборке из
   исходников попадает в образ как `APP_COMMIT`).

## Как обновить копию базы

Команды выполняются на `coolify-triglav.jabc.loc` (SSH root). Контейнеры:
боевой PostgreSQL — `zhdyg3vfm3iz409w0nn3fdko`, пробный —
`duxpk24ogu79ivvcc6rqr5hv`.

```bash
# 1. Выгрузка из боевого контейнера (только чтение), файл на хосте
docker exec zhdyg3vfm3iz409w0nn3fdko pg_dump -U postgres -Fc -d support_bot \
  > /tmp/tgo_stage.dump

# 2. Заливка в пробный контейнер
docker cp /tmp/tgo_stage.dump duxpk24ogu79ivvcc6rqr5hv:/tmp/tgo_stage.dump
docker exec duxpk24ogu79ivvcc6rqr5hv \
  pg_restore -U postgres -d support_bot --no-owner /tmp/tgo_stage.dump

# 3. Удалить файлы выгрузки (хост и контейнер)
docker exec duxpk24ogu79ivvcc6rqr5hv rm -f /tmp/tgo_stage.dump
rm -f /tmp/tgo_stage.dump
```

Если приложение уже работало — остановить его перед заливкой и запустить
обратно (миграции накатятся заново на копию старой схемы, см. раздел 6
README.md). Восстановление поверх работающего приложения приведёт к тому, что
оно доработает миграции и запись поверх.

## Как удалить среду целиком

В панели Coolify у каждого ресурса окружения `staging` — Delete (для баз с
удалением томов), затем удалить само окружение. Через API — то же самое:
`DELETE /api/v1/applications/g8tgjfmpejwakphpy7ujs9rn`,
`DELETE /api/v1/databases/duxpk24ogu79ivvcc6rqr5hv`,
`DELETE /api/v1/databases/9o6vm1ijs8gphrthbw0z8en2`.

После удаления ресурсов:

- удалить имя `beforetheygo-stage.web.codecitadel.ru` из карты потока 443
  (`/etc/nginx/stream.d/stream-https-front.conf`) и блок порта 80
  (`/etc/nginx/http.d/beforetheygo-stage.web.codecitadel.ru.conf`) на
  `nginx.jabc.loc`, `nginx -t`, reload;
- раздел «Пробная среда» в `connections.md` — удалить.

## Что пошло не так на копии боевой базы

Вход для плана выкатки на боевую (9u9.10.1):

1. **Миграции saas на копии боевой схемы прошли без ошибок.** Все 6 новых
   (`20261210080000`…`20261211110000`) применились при старте контейнера к
   восстановленной боевой базе (13 миграций, все с `finished_at`, логов об
   ошибках нет). Препятствий для боевой выкатки по миграциям не видно.
2. **Окно healthcheck по умолчанию меньше старта приложения.** Coolify вносит
   `HEALTHCHECK` при запуске контейнера; по умолчанию 10 попыток × 5 сек ≈
   50 сек. Приложение при старте сначала гонит миграции
   (`docker-entrypoint.sh` → `prisma migrate deploy`) — на копии боевой базы
   это заняло всё окно, контейнер получил `unhealthy`, выкатка откатилась.
   Лечится настройками ресурса: `health_check_start_period=120` (льготное
   время, ошибки не считаются), `health_check_interval=10`,
   `health_check_retries=30`.
3. **Healthcheck бьёт в `localhost`, а приложение слушает только IPv4.**
   Команда проверки, которую Coolify подставляет при запуске контейнера, —
   `curl http://localhost:3000/health || wget http://localhost:3000/health`.
   Приложение жёстко слушает `0.0.0.0` (`src/http/server.ts`), а в Alpine
   `localhost` резолвится в `::1` — busybox wget получает `Connection refused`
   на каждый зонд, контейнер помечается `unhealthy` даже при живом приложении
   (проверка `wget http://127.0.0.1:3000/health` изнутри контейнера при этом
   проходит). Лечится настройкой ресурса `health_check_host=127.0.0.1` — без
   правок кода. Для боевой (9u9.10.1): у боевого ресурса health-проверка
   сейчас выключена вовсе (`health_check_enabled=false`); если включать —
   сразу выставить и `health_check_host`, и окно из п. 2. Отдельная задача на
   подумать: слушать `'::'` (dual-stack) в `server.listen` — тогда `localhost`
   заработает сам.
4. **Первый запуск свежесозданного контейнера может висеть ~6 минут, второй
   стартует мгновенно.** Наблюдалось дважды (выкатки 3 и 4): контейнер
   стартует, миграции отвечают «No pending», дальше тишина 5–6 минут, затем
   (`RestartCount` 0, но `StartedAt` свежее создания) мгновенный успешный
   старт за ~1 сек. На выкатку закладывать запас по окну healthcheck; если
   воспроизведётся на боевой — разбираться отдельно (подозрение на первый
   запуск `prisma` CLI в свежем контейнере).
5. **`git_repository` — только в формате `owner/repo.git`.** Полный URL
   переживает создание, но ломает выкатку (`git ls-remote … exit 128`, URL
   склеивается как `https://github.com/https://github.com/…`). Подробности в
   «Замечания по API» ниже.
6. **Внешний nginx: блок порта 80 обязан проксировать на 10.20.0.210, не
   редиректить и не вести на другой хост.** Карта потока 443
   (`stream-https-front.conf`) при заведении имени была верной
   (`beforetheygo-stage → coolify-triglav`), а в блоке `/etc/nginx/http.d/`
   `proxy_pass` указывал на 10.20.0.216 — чужую машину. Симптомы: на порт 80
   отвечал 308-редирект на https (`Server: nginx`), выпуск сертификата
   Let's Encrypt падал — HTTP-01 challenge после редиректа приходил на 443,
   где токен http-01 Traefik не отдаёт (`acme: error: 403 :: unauthorized ::
   Invalid response … 404`), сертификат оставался дефолтным
   (`CN=TRAEFIK DEFAULT CERT`). У боевого имени блок составлен по той же
   схеме с `proxy_pass http://10.20.0.210` — образец для копирования.
7. **`/health` пробной среды всегда отдаёт `commit:"dev"`.** Coolify при
   сборке из Dockerfile не передаёт build-arg `APP_COMMIT` (кладёт в контейнер
   только `SOURCE_COMMIT` — хеш сборки), поэтому поле commit в пробной среде
   не показывает версию. Для боевой это неактуально: там образ собирает
   GitHub Actions с `APP_COMMIT`.

## Замечания по API Coolify 4.7.10

Пригодится, если среду придётся пересоздавать скриптом:

- домен приложения хранится в поле `fqdn` (в ответах чтения); **записывается**
  только через поле `domains` — `PATCH` с `fqdn` отдаёт 422 «Use the domains
  field to set application URLs»;
- `POST /applications/public` нормализует репозиторий в формат `owner/repo.git`
  (префикс `https://github.com/` отрезает), а `PATCH` — нет: если записать
  полный URL, выкатка падает с `git ls-remote … exit 128` — в журнале сборки
  URL вида `https://github.com/https://github.com/…`;
- каждая переменная окружения живёт в двух копиях (`is_preview` true/false);
  одиночный `PATCH /applications/{uuid}/envs {key,value}` правит только боевую
  копию (`is_preview=false`), preview-копия правится через
  `…/envs/bulk` с `"is_preview": true`; эндпоинта `…/envs/{uuid}` нет;
- ресурсы создаются `POST /databases/postgresql`, `POST /databases/redis`,
  `POST /applications/public` с `server_uuid`, `destination_uuid`,
  `project_uuid`, `environment_name`.
