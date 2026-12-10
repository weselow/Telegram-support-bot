# Project Conventions

Извлечено из кода 2026-07-28. Три отдельных пакета: бэкенд (`src/`), встраиваемый виджет чата (`chat-widget/`) и кабинет (`admin/`, раздел «admin/» ниже) — у них **разные** соглашения, не переносить одни на другой. Модули каналов посетителя (`src/channels/`) и их потоки сверены с кодом 2026-12-10.

## Tech Stack

### Бэкенд (корень репозитория)
- TypeScript 5.9.3, Node >= 22, ESM (`"type": "module"`)
- tsconfig: `target ES2022`, `module NodeNext`, `strict: true` + `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noUnusedLocals/Parameters`, `noImplicitReturns`
- grammy 1.38 — Telegram Bot API
- Fastify 5.6 + `@fastify/static`, `@fastify/multipart`, `@fastify/websocket`, `ws` 8.18
- Prisma 7.2 + `@prisma/adapter-pg`, PostgreSQL 16
- BullMQ 5.66 + ioredis 5.8 (Redis 7) — очереди задач, ограничение частоты запросов, временное хранение
- pino 10 (+ pino-pretty в разработке) — журналирование
- Sentry `@sentry/node` 10.32
- zod 4.2 — проверка окружения и `config/settings.json`
- Vitest 4 + `@vitest/coverage-v8`, ESLint 9 (`strictTypeChecked` + `stylisticTypeChecked`), Prettier 3.7
- Менеджер пакетов: **pnpm**

### Виджет (`chat-widget/`)
- TypeScript 5.7, сборка esbuild 0.24 (`esbuild.config.js`), `moduleResolution: bundler`
- Без внешних зависимостей во время выполнения — только браузерные API
- Vitest 4 + jsdom, псевдоним путей `@/*` → `./src/*`
- Собранные файлы копируются в `public/chat-widget/` командой `pnpm --filter ... run build`

### Инфраструктура
- docker-compose: только локальная разработка — `app` + postgres + redis; образ `ghcr.io/weselow/telegram-support-bot`
- Production — Coolify: приложение, PostgreSQL и Redis отдельными ресурсами, HTTPS и домен на встроенном прокси. Подробности в `docs/deployment/README.md`
- GitHub Actions: `test.yml` (линт+typecheck, юнит-тесты с покрытием, интеграционные тесты на postgres:5433/redis:6380, отдельная задача `admin` для кабинета), `deploy.yml` (сборка образа → webhook Coolify), `claude*.yml`

## Architecture

- **Стиль:** слоями, без классов на бэкенде. `bot / http → services → db/repositories → prisma`
- **Точка входа:** `src/index.ts` — последовательный запуск (БД → рабочие процессы → HTTP → бот) и корректное завершение по SIGINT/SIGTERM
- **Поток Telegram:** `bot/bot.ts` регистрирует обработчики через `bot.on(...).filter(...)` (фильтр по типу чата и группе проекта `ctx.project.groupId`; проект кладёт в контекст реестр ботов `bot/bot-registry.ts`) → `bot/handlers/*.ts` → сервисы
- **Поток HTTP:** `http/server.ts` регистрирует модули маршрутов (`fastify.register`) → `http/routes/*.ts` → сервисы. Маршрут = экспортируемая функция-модуль Fastify
- **Поток WebSocket:** `http/ws/websocket.ts` (регистрация) → `handler.ts` (разбор + маршрутизация по типу сообщения через `switch`) → сервисы; `connection-manager.ts` держит активные соединения
- **Поток сообщения посетителя:** входящие из любого места (`bot/handlers/message.ts`, `onboarding.ts` — личка; `services/web-chat.service.ts` — виджет) → `acceptVisitorMessage` (`services/visitor-message.service.ts`): переоткрытие, показ сотрудникам, запись истории, смена статуса. Показ сотрудникам — единственная функция `showToSupport` (`services/message.service.ts`)
- **Поток ответа сотрудника:** `bot/handlers/support.ts` → `deliverSupportReply` (`services/reply.service.ts`): одна запись истории до отправки, затем `deliverReply` у каждого модуля канала посетителя
- **Открытие обращения:** `openSupportTicket` (`services/topic.service.ts`) — тема, карточка, таймеры SLA под блокировкой; зовут личка (`bot/handlers/onboarding.ts`) и виджет (`services/web-chat.service.ts`)
- **Стол поддержки** (`SupportDesk`, `services/support-desk.ts`): `{ api, projectId, groupId }` — бот и группа поддержки проекта. Сервисы стороны сотрудников (`showToSupport`, `openSupportTicket`, `updateTicketCard`, `autoChangeStatus`, `reopenTicket`, `acceptVisitorMessage`, `getGroupAdmins`) берут группу только с него, не из env. Строят его обработчики бота из `ctx` (`supportDeskOf` / `requireSupportDesk` в `bot/context.ts`), а веб-чат и фоновые задачи — `getSupportDesk(projectId)` (`bot/bot-registry.ts`): `null`, если бот проекта не запущен или группы нет. При `null` закрытие обращения всё равно проходит (карточка и тема не трогаются, warn), остальное — отказ с warn. Поэтому очереди запускаются после `startBots` и останавливаются до `stopBots` (`src/index.ts`)
- **Фоновые задачи:** BullMQ, очереди в `jobs/queues.ts`, рабочие процессы `jobs/*.worker.ts` (SLA-напоминания, автозакрытие)
- **Доступ к данным:** тонкая обёртка-репозиторий поверх Prisma (`src/db/repositories/*.repository.ts`). Интерфейсов репозиториев нет, обёртка возвращает Prisma-модели напрямую
- **Проверка данных:** zod только для окружения (`config/env.ts`) и `config/settings.ts`. Тела HTTP-запросов и сообщения WebSocket проверяются вручную (защитные функции вида `isValidClientMessage`, проверки длины через константы `MESSAGE_MAX_LENGTH`)
- **Преобразование данных:** ручное, библиотек нет
- **Обработка ошибок:** исключения + перехват на границах. Глобальный `bot.catch` в `bot/bot.ts`; в HTTP-маршрутах локальный `try/catch` → `{ success: false, error: { code, message } }`; сервисы либо пробрасывают исключение, либо возвращают `null`. Паттернов Result/Either нет
- **Внедрение зависимостей:** отсутствует. Модули импортируют друг друга напрямую; подмена в тестах — через `vi.mock`
- **Модули каналов посетителя** (`src/channels/`, сделаны 2026-12-10): общий тип с набором функций — `VisitorChannel` (`types.ts`: `deliverReply` обязательна, `editReply`, `notifyStatusChanged`, `notifyAutoclosed`, `notifyChannelLinked` — по желанию); на каждый канал — объектный литерал этого типа: `telegramVisitor` (`telegram-visitor.ts`, личка), `webVisitor` (`web-visitor.ts`, виджет на сайте). Сервисы берут модуль из одного словаря `visitorChannels` (`index.ts`) по каналам посетителя (`getVisitorChannels`). Отказ модуля при доставке ответа — не исключение, а исход `failed` в возвращённом значении (`deliverSupportReply`); `notifyVisitorChannels` ловит отказ сама и пишет в журнал и в Sentry. Сервисы не выбирают действия по каналу посетителя; исключение — два места, где канал записи переводится в имя источника для протокола виджета (`mapMessageToChat` в `web-chat.service.ts`, `deliverReply` в `web-visitor.ts`). Это не внедрение зависимостей: классов и библиотек нет, в тестах — `vi.mock`. Сторона сотрудников (тема в группе, карточка, ответы сотрудников) модулями не выделена. Как добавить канал и что осталось — `docs/architecture/channels-refactor-idea.md`
- **Состояние модуля:** синглтоны в переменных модуля (`let server`, `let worker`) с функциями `startX` / `stopX`
- **Sentry:** `captureError(error, { action, ...context })` и `addBreadcrumb(...)` из `config/sentry.js` — вызывать рядом с `logger.error`

## Structure

```
src/
├── index.ts                  точка входа, запуск и остановка
├── bot/
│   ├── bot.ts                экземпляр grammy, регистрация обработчиков, bot.catch
│   ├── handlers/             обработчики обновлений Telegram (+ __tests__/)
│   └── middleware/
├── http/
│   ├── server.ts             экземпляр Fastify, регистрация маршрутов
│   ├── routes/               модули маршрутов Fastify (+ __tests__/)
│   ├── middleware/           хуки (bot-filter)
│   ├── utils/                разбор cookie сессии
│   └── ws/                   WebSocket: websocket.ts, handler.ts, connection-manager.ts, types.ts
├── services/                 бизнес-логика (+ __tests__/)
├── channels/                 каналы посетителя (+ __tests__/)
│   ├── types.ts              VisitorChannel, SupportReply, DeliveryResult
│   ├── index.ts              словарь visitorChannels и getVisitorChannels
│   ├── telegram-visitor.ts   telegramVisitor — личка
│   ├── web-visitor.ts        webVisitor — виджет на сайте
│   └── notify.ts             notifyVisitorChannels — событие во все каналы
├── db/
│   ├── client.ts             экземпляр PrismaClient + connect/disconnect
│   ├── repositories/         обёртки над Prisma
│   └── __tests__/            настройка и интеграционные тесты БД
├── jobs/                     очереди BullMQ и рабочие процессы
├── config/                   env, settings, messages, redis, sentry
├── constants/                словари меток статусов
├── utils/                    logger, cors, file-validation
└── generated/prisma/         сгенерированный клиент Prisma — НЕ РЕДАКТИРОВАТЬ

chat-widget/src/
├── widget.ts                 класс ChatWidget + WIDGET_VERSION
├── core/                     StateManager, EventEmitter
├── transport/                HttpClient, WebSocketClient
├── ui/                       компоненты интерфейса
├── utils/, types/, styles/
└── __tests__/                зеркалит структуру src/

prisma/                       schema.prisma + migrations/
config/settings.json          сроки SLA и автозакрытия (проверяется zod)
```

## Naming

**Файлы:** kebab-case, суффикс по роли:
- `*.service.ts` — сервисы; `*.repository.ts` — репозитории; `*.worker.ts` — рабочие процессы
- Маршруты — без суффикса (`chat.ts`, `health.ts`), кроме `media.routes.ts` (единичное исключение)
- Обработчики бота — без суффикса (`start.ts`, `message.ts`)
- Тесты — `[имя].test.ts`, интеграционные — `[имя].integration.test.ts`

**Экспорты:**
- Репозитории — объект: `export const userRepository = { async findById(...) {...} }`. Один объект = одна таблица
- Сервисы — **отдельные функции**: `export async function createTicket(...)`. Не заворачивать сервис в объект: классов на бэкенде нет, объект-обёртка создаёт видимость сущности с состоянием там, где её нет, и мешает точечному импорту. Исключений в коде нет
- Обработчики — `export async function startHandler(ctx: Context): Promise<void>`
- Маршруты — `export function askSupportRoute(fastify: FastifyInstance)` / `export async function chatRoutes(...)`
- Классов на бэкенде **нет ни одного**. В виджете, наоборот, всё классы

**Прочее:**
- Интерфейсы без префикса `I`. Данные для создания — `CreateXData`, результат — `XResult`
- Константы модуля — `SCREAMING_SNAKE_CASE` вверху файла (`MESSAGE_MAX_LENGTH`, `REDIRECT_TTL`)
- Методы: `findBy*` для чтения (возвращают `null`), `create`, `update*`; сервисы — `getX`, `startX`/`stopX`/`cancelX`
- Импорты типов обязательно через `import type` (правило ESLint `consistent-type-imports`)
- **Импорты на бэкенде — с расширением `.js`** (NodeNext): `import { logger } from '../utils/logger.js'`. В виджете — **без расширения**
- Стиль: точки с запятой, одинарные кавычки, ширина 100, отступ 2 (`.prettierrc`). В виджете точки с запятой **не ставятся**

## Testing

- **Инструмент:** Vitest 4, `globals: true`, среда `node` (в виджете — `jsdom`)
- **Расположение:** тесты лежат рядом с кодом в `src/**/__tests__/`. Корневые папки `tests/unit/` и `tests/integration/` содержат только `.gitkeep` — не использовать
- **Проверки:** встроенный `expect` (`toEqual`, `toBe`, `toBeNull`, `rejects.toThrow`)
- **Заглушки:** `vi.mock('../путь.js', () => ({...}))` на уровне файла + `vi.fn()`; `vi.clearAllMocks()` в `beforeEach`; доступ к заглушкам через `await import(...)` внутри `beforeEach`. Папка `src/db/repositories/__mocks__/` пуста — механизм автозаглушек Vitest не используется
- **Именование:** внешний `describe` — **имя проверяемого модуля без расширения**: `describe('ticket.service')`, `describe('file-validation')`, `describe('ask-support')`. Не писать `describe('TicketService')` — класса с таким именем не существует, заголовок вводит в заблуждение и не находится поиском по репозиторию. Вложенный `describe('имяФункции')`, случаи — `it('should ...')`. В виджете классы настоящие, там внешний `describe` — имя класса (`describe('StateManager')`)
- **Структура:** Arrange-Act-Assert без комментариев-заголовков; тестовые данные — объектные литералы прямо в тесте, построителей и фабрик нет
- **Интеграционные тесты:** отдельный `vitest.integration.config.ts`, **настоящая** PostgreSQL в Docker на порту 5433. Каждый запуск заводит собственную базу `support_bot_test_<метка>_<случайное>` (`globalSetup.ts` создаёт её, накатывает миграции и удаляет после прогона) — так два одновременных запуска не затирают данные друг другу. Адрес базы вычисляется в одном месте: `src/db/__tests__/test-database-url.ts`; если `DATABASE_URL_TEST` задана снаружи (CI), она используется как есть. Переменные окружения задаются в `integration-setup.ts`. Запуск: `pnpm run test:integration` (нужен `docker compose up -d postgres redis`)
- **Покрытие:** порог 60% по всем метрикам; большой список исключений в `vitest.config.ts` — при добавлении тестов на файл из списка убрать его оттуда

## admin/ (кабинет)

Сделан 2026-12-10 (9u9.6.2). Отдельный пакет, как `chat-widget/`: свой `package.json` и свой `pnpm-lock.yaml`, рабочего пространства pnpm нет. Соглашения бэкенда сюда не переносятся.

- **Стек:** React 19, Vite 8, TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), react-router 7. Тесты — Vitest + jsdom + @testing-library/react, порог покрытия 60%. Наборов компонентов и CSS-библиотек нет
- **Стиль кода:** как в виджете — без точек с запятой, импорты без расширения. Компоненты — функции, файл компонента `PascalCase.tsx`, остальное — kebab-case
- **Сборка и раздача:** `base: '/admin/'`; Vite собирает в `admin/dist`, Dockerfile (этап `admin-builder`) кладёт её в `public/admin`, Fastify раздаёт модулем `src/http/admin-static.ts`: файл есть — он, иначе `index.html`; `assets/*` — на год, `index.html` — `no-cache`; на `/admin` строгая политика безопасности — встроенные скрипты, стили с чужих адресов и шрифты с чужих адресов не работают
- **Разработка:** `pnpm dev` в `admin/` (порт 5174), запросы `/api` уходят на `http://localhost:3000`
- **Запросы:** только через `src/api/client.ts` (`apiRequest`: разбор `{ success, data | error }`, ошибка — `ApiError`, ответ 401 переводит на экран входа; `describeError` — текст для человека). На раздел — свой файл `src/api/<раздел>.ts`
- **Сессия:** `SessionProvider` держит ответ `GET /api/admin/me`; ворота `RequireSession` (нет входа → `/login?next=<адрес>`, заявка PENDING → экран ожидания), `RequireServiceOwner` (разделы владельца сервиса) и `RequireProjectId` (в адресе не число → «Проект не найден»). Адрес возврата после входа проверяет `safeReturnPath` (`session/return-path.ts`): только путь внутри кабинета
- **Адреса и меню:** все адреса — в `src/routes.tsx`, пункты меню, вкладки настроек и шаги мастера — в `src/layout/navigation.ts`. Разделы проекта — `/projects/:projectId/<раздел>`, мастер — `/projects/new` (шаг 1) и `/projects/:projectId/setup/<шаг>`. Каждая страница — свой файл в `src/pages/`; задача экрана правит свою страницу и свой файл запросов, а не список адресов
- **Оформление:** переменные — `src/styles/tokens.css` (из `docs/saas-platform/mockups/mockup.css`), общие классы — `base.css`, каркас — `layout.css`. Разметка страниц — по макетам `docs/saas-platform/mockups/`. На экране уже 860px меню сворачивается под кнопку «Меню»
- **Тесты:** рядом с кодом (`*.test.ts(x)`), внешний `describe` — имя модуля или компонента. Сервер подменяется `fakeServer` из `src/test/render-app.tsx`, приложение целиком — `renderApp(путь)`
- **Тексты интерфейса** — на русском; у полей метки, фокус виден, действия — `<button>`, переходы — ссылки

## Do NOT Use

- **Не редактировать `src/generated/prisma/**`** — перегенерируется командой `pnpm run db:generate`
- **Не заводить классы на бэкенде** — только функции и объектные литералы
- **Не заводить интерфейсы над репозиториями** и не абстрагировать Prisma глубже тонкой обёртки
- **Не применять паттерн Result/Either** — исключения плюс `null` для «не найдено»
- **Не подключать библиотеки внедрения зависимостей** (tsyringe, inversify) — их нет и модули связаны прямыми импортами
- **Не подключать библиотеки преобразования данных** (AutoMapper-подобные) — преобразование ручное
- **Не добавлять зависимости во время выполнения в `chat-widget/`** — виджет намеренно без внешних зависимостей
- **Не использовать `: any`** — в рабочем коде бэкенда нет ни одного вхождения; ESLint настроен на `strictTypeChecked`
- **Не писать `console.log`** в рабочем коде — только `logger` из `utils/logger.js` (исключения: `config/env.ts` до инициализации журнала и настройка тестов)
- **Не глотать ошибки молча** — рядом с `logger.error` вызывать `captureError` с полем `action`
- **Не использовать npm/yarn** — только pnpm (в репозитории `pnpm-lock.yaml`)
- **Не класть тесты в корневые `tests/unit` и `tests/integration`** — они не подключены к рабочему процессу
