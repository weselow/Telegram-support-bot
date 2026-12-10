# Архитектура Web Chat API

Схемы и имена сверены с кодом 2026-12-10, после выделения каналов посетителя в модули
(`src/channels/`). Если код меняется, схемы правятся вместе с ним.

## Концепция

Один пользователь может использовать **оба канала одновременно** (Web + Telegram). Все
сообщения синхронизируются через единую тему в группе поддержки. Промежуточного
маршрутизатора нет: потоками владеют сервисы ядра (`services/`), а каналу посетителя — личке
и виджету — соответствует модуль в `src/channels/`.

```
┌─────────────────────────────────────────────────────────────┐
│                   ГРУППА ПОДДЕРЖКИ (Telegram)               │
│                                                             │
│  Тема обращения (из виджета — "Web: abc12345")              │
│    [WEB] Здравствуйте, нужна помощь                         │
│    [TG] Продолжаю с телефона                                │
│    Ответ сотрудника: Добрый день! Чем помочь?               │
│    [WEB] Как оформить возврат?                              │
│                                                             │
└──────────────────────────────┬──────────────────────────────┘
                               │ тема, карточка, показ в теме
┌──────────────────────────────┴──────────────────────────────┐
│  ЯДРО — сервисы (services/)                                 │
│    topic.service            открыть обращение               │
│    visitor-message.service  принять сообщение посетителя    │
│    message.service          показать сотрудникам в теме     │
│    reply.service            доставить ответ посетителю      │
│    status.service           статусы обращения               │
│                                                             │
└──────────────────────────────┬──────────────────────────────┘
                               │ словарь visitorChannels
                               │ (channels/index.ts)
               ┌───────────────┴────────────────┐
               ▼                                ▼
┌──────────────────────────┐      ┌──────────────────────────┐
│  Канал посетителя        │      │  Канал посетителя        │
│  telegram-visitor.ts     │      │  web-visitor.ts          │
│  telegramVisitor         │      │  webVisitor              │
│                          │      │                          │
│  Личка Telegram          │      │  Виджет на сайте         │
│  (grammY Bot)            │      │  (WebSocket)             │
└──────────────────────────┘      └──────────────────────────┘
```

Входящие идут теми же сервисами в обратную сторону: виджет → `http/ws/handler.ts` →
`web-chat.service.ts`; личка → `bot/handlers/*.ts`. Обе доходят до `acceptVisitorMessage` —
точки приёма, общей для всех каналов. Как устроены модули и как добавить канал —
`docs/architecture/channels-refactor-idea.md`.

## Идентификация пользователя

### Session ID (Web)

Cookie ставит маршрут `POST /api/chat/init` (`setSessionCookie` в `http/routes/chat.ts`):

```
Cookie: webchat_session=<UUID v4>
- Path: /
- Max-Age: 31536000 (1 год)
- HttpOnly: true
- В боевом режиме: SameSite=None; Secure; Partitioned — так cookie работает на чужом
  сайте (для SameSite=None обязателен Secure; Partitioned изолирует её по сайту);
  в разработке: SameSite=Lax
```

Если cookie нет, сессию можно передать параметром адреса WebSocket
(`?session=<sessionId>`); с тем же идентификатором она сохранена в localStorage виджета.

### Связывание каналов

Один User record может иметь:
- Только `webSessionId` — начал в веб-чате
- Только `tgUserId` — начал в Telegram
- **Оба** — связал каналы (после миграции или по /start с веб-сессией)

```typescript
// Пример User record с обоими каналами
{
  id: "uuid",
  webSessionId: "abc123-def456",  // Web идентификатор
  tgUserId: 307865745n,           // Telegram идентификатор
  tgUsername: "ivan_petrov",
  topicId: 42,                    // Единая тема
  status: "IN_PROGRESS"
}
```

Какие каналы у посетителя, решает `getVisitorChannels` (`src/channels/index.ts`) — по тем
же двум столбцам: есть `tgUserId` — личка, есть `webSessionId` — виджет. Ядро обходит эти
каналы при доставке ответа (`deliverSupportReply`) и уведомлениях (`notifyVisitorChannels`).

## Потоки сообщений

Подробные схемы — в `message-flow.md`.

### 1. Web → Support Group

```
User (Web Widget)
    │
    ▼ WebSocket: {type: "message", data: {text: "..."}}
    │
http/ws/handler.ts — handleMessage()
    │
    ▼ Проверить текст, длину (до 4000) и частоту
    │
services/web-chat.service.ts — sendMessage()
    │
    ▼ Найти User по webSessionId
    │
services/topic.service.ts — openSupportTicket()
    │   только если темы ещё нет: тема, карточка, SLA-таймеры
    │
services/visitor-message.service.ts — acceptVisitorMessage()
    │
    ▼ Переоткрыть закрытое обращение;
    │ services/message.service.ts — showToSupport():
    │ текст с приставкой [WEB] в тему
    │
Support Group Topic
    │
    ▼ Сохранить в messages_map (channel: WEB)
    │
    ▼ Снять автозакрытие, сменить статус
    │
Database
```

### 2. Telegram → Support Group

```
User (Telegram DM)
    │
    ▼ grammY: message event
    │
bot/handlers/message.ts — privateMessageHandler()
    │
    ▼ Проверить частоту; идёт знакомство нового посетителя —
    │ отдать сообщение ему; нет пользователя или темы —
    │ начать знакомство
    │
services/visitor-message.service.ts — acceptVisitorMessage()
    │   visitorMessageFromTelegram() собирает сообщение для ядра
    │
    ▼ Переоткрыть закрытое обращение; showToSupport() — текст в тему
    │   (без приставки; с [TG], если у посетителя есть и виджет)
    │
Support Group Topic
    │
    ▼ Сохранить в messages_map
    │   (channel: TELEGRAM, dmMessageId)
    │
    ▼ Снять автозакрытие, сменить статус
```

Первый вопрос нового посетителя идёт тем же путём — из `bot/handlers/onboarding.ts`.

### 3. Support → User (оба канала)

```
Support Group Topic
    │
    ▼ grammY: message event
    │
bot/handlers/support.ts — supportMessageHandler()
    │   buildSupportReply(): текст и вложение; если сотрудник ответил
    │   на конкретное сообщение — ещё и запись его истории (replyTo)
    │
    ▼ deliverSupportReply() (services/reply.service.ts)
    │   одна запись в messages_map до отправки, затем каналы
    │   посетителя по порядку (getVisitorChannels), каждый —
    │   независимо от остальных
    │
    ├─── channels/telegram-visitor — deliverReply() ──► Telegram DM
    │        ответом на то же сообщение посетителя;
    │        номер сообщения дописывается в запись
    │
    └─── channels/web-visitor — deliverReply() ──► sendToUser() → Web Widget
             нет соединения — не отказ: ответ уже в messages_map,
             виджет прочитает его из истории
    │
    ▼ handleDeliveryResult(): снять SLA-таймеры, сменить статус;
        о каналах, куда ответ не дошёл, — заметка сотруднику в тему
```

## WebSocket Protocol

### Подключение

```
wss://chat.example.com/ws/chat?session=<sessionId>
```

### События (Server → Client)

```typescript
// Новое сообщение
{
  type: "message",
  data: {
    id: "msg-uuid",
    text: "Текст сообщения",
    from: "support" | "user",
    channel: "web" | "telegram",
    timestamp: "2025-12-28T18:00:00Z",
    replyTo: "msg-uuid"       // необязательно: запись истории, на которую
                              // сотрудник ответил; виджет пока не показывает
  }
}

// Статус тикета изменён
{
  type: "status",
  data: { status: "IN_PROGRESS" }
}

// Пользователь перешёл в Telegram
{
  type: "channel_linked",
  data: { telegram: "@username" }
}
```

### События (Client → Server)

```typescript
// Отправить сообщение
{
  type: "message",
  data: {
    text: "Текст сообщения",
    replyTo: "msg-uuid"       // необязательно: запись истории, на которую
                              // отвечает посетитель; виджет 0.1.14 не передаёт
  }
}

// Индикатор печати
{
  type: "typing",
  data: { isTyping: true }
}

// Закрыть тикет
{
  type: "close",
  data: { resolved: true }
}
```

## Миграция Web → Telegram

### Сценарий: Пользователь хочет продолжить в Telegram

1. **Web Widget:** Кнопка "Продолжить в Telegram"
2. **API:** `POST /api/chat/link-telegram` → возвращает `{ token, telegramUrl }`
3. **Переход:** `https://t.me/dellshop_support_bot?start=link_<token>`
4. **Bot:** Получает `/start link_<token>`
5. **Bot:** Находит User по token, добавляет `tgUserId` в ту же запись `users`
6. **WebSocket:** Отправляет `channel_linked` event

История никуда не копируется: запись пользователя одна, тема у неё уже есть,
вся переписка изначально лежит в этой теме.

### После связывания

- Оба канала активны
- Сообщения из Web помечаются `[WEB]` в теме
- Сообщения из Telegram помечаются `[TG]` (или без пометки)
- Ответы поддержки доставляются в **оба** канала

## Хранение сообщений (Offline)

Если пользователь offline (нет WebSocket соединения):

1. Сообщения сохраняются в `messages_map` как обычно — запись ответа поддержки
   создаётся до отправки в каналы
2. Виджет читает их из истории при загрузке страницы:
   `GET /api/chat/history?limit=50`
3. Сам WebSocket накопленные сообщения при повторном соединении не повторяет. Параметр
   `after=<lastMessageId>` сервер поддерживает, но виджет (версия 0.1.14) его не использует

## Компоненты

```
src/
├── http/
│   ├── routes/
│   │   └── chat.ts                 # HTTP-маршруты: bot-info, bot-avatar, init, history,
│   │                               #   status, message, upload, link-telegram, close
│   └── ws/
│       ├── websocket.ts            # регистрация /ws/chat, проверка источника и сессии
│       ├── handler.ts              # разбор сообщений виджета: message, typing, close, pong
│       ├── connection-manager.ts   # активные соединения, sendToUser / sendToSession
│       └── types.ts                # типы событий WebSocket
├── services/
│   ├── web-chat.service.ts         # виджетная сторона: сессия, история, отправка,
│   │                               #   файлы, связывание с Telegram
│   ├── visitor-message.service.ts  # приём сообщения посетителя — общий для каналов
│   ├── message.service.ts          # показ сообщения сотрудникам в теме
│   ├── reply.service.ts            # ответ сотрудника: доставка через каналы
│   ├── topic.service.ts            # открытие обращения: тема, карточка, SLA
│   └── status.service.ts           # статусы обращения
└── channels/                       # каналы посетителя
    ├── types.ts                    # VisitorChannel, SupportReply, DeliveryResult
    ├── index.ts                    # словарь visitorChannels, getVisitorChannels
    ├── telegram-visitor.ts         # личка Telegram
    ├── web-visitor.ts              # виджет на сайте
    └── notify.ts                   # notifyVisitorChannels — событие во все каналы
```

С веб-чатом связаны и обработчики бота: `bot/handlers/support.ts` — ответ сотрудника,
`bot/handlers/start.ts` — `/start link_<token>`, `bot/handlers/message.ts` и
`bot/handlers/onboarding.ts` — сообщения из лички.

## Зависимости

```json
{
  "@fastify/websocket": "^11.2.0",  // WebSocket для Fastify
  "ws": "^8.18.3"                   // Базовая WS библиотека
}
```
