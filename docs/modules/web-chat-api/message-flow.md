# Message Flow - Web Chat API

## Обзор

Документ описывает потоки сообщений между тремя точками:
1. **Chat Widget** — виджет на сайте (WebSocket)
2. **Telegram DM** — личные сообщения боту
3. **Тема поддержки** — тема (топик) в группе поддержки

Все имена функций и файлов в схемах ниже взяты из `src/` — если код меняется,
схему нужно поправить вместе с ним.

---

## 1. Web User → Support

### Сценарий: Пользователь пишет через веб-виджет

```
┌────────────────────────────┐
│  Chat Widget (браузер)     │
└──────────────┬─────────────┘
               │ WebSocket: {"type":"message","data":{"text":"Привет"}}
               ▼
┌────────────────────────────┐
│ http/ws/handler.ts         │
│ handleWebSocketMessage()   │
└──────────────┬─────────────┘
               │ 1. Проверить формат, длину (до 4000) и частоту
               ▼
┌────────────────────────────┐
│ services/web-chat.service  │
│ sendMessage()              │
└──────────────┬─────────────┘
               │ 2. Найти пользователя по webSessionId
               │ 3. Найти или создать тему (ensureTopic)
               ▼
┌────────────────────────────┐
│ bot.api.sendMessage()      │
│ (grammy)                   │
└──────────────┬─────────────┘
               │ 4. Текст с префиксом [WEB] в тему группы
               ▼
┌────────────────────────────┐
│  Тема поддержки (Telegram) │
└──────────────┬─────────────┘
               │
               ▼
┌────────────────────────────┐
│ messageRepository          │
│ .createWebMessage()        │
└────────────────────────────┘
               │ 5. Запись в messages_map:
               │    userId, topicMessageId,
               │    direction: USER_TO_SUPPORT,
               │    channel: WEB, text
```

После записи в базу обработчик подтверждает отправку самому виджету:
`sendToSession(sessionId, 'message', ...)` из `http/ws/connection-manager.ts`.

Тот же `sendMessage()` вызывается из HTTP-маршрута `POST /api/chat/message`
(`http/routes/chat.ts`) — это запасной путь, когда WebSocket недоступен.
Файлы идут через `POST /api/chat/upload` → `sendFile()` в том же сервисе.

### Формат сообщения в теме

```
[WEB] Привет, нужна помощь с заказом
```

Префикс `[WEB]` указывает что сообщение пришло из веб-чата.

### Создание темы под нагрузкой

Сообщение и файл могут прийти почти одновременно, поэтому создание темы идёт под
блокировкой в Redis (`lock:topic:{userId}`, срок жизни 15 секунд). Захвативший
блокировку перечитывает обращение из базы и создаёт тему; остальные ждут
освобождения и получают уже готовый идентификатор темы. Если Redis недоступен,
блокировка не берётся, но перечитывание из базы остаётся — в журнал пишется
предупреждение.

### Смена статуса обращения

Сообщение или файл из виджета проходит ту же цепочку статусов, что и сообщение
из Telegram (`bot/handlers/message.ts`):

| Статус до сообщения | Что происходит |
|---------------------|----------------|
| `CLOSED` | Обращение переоткрывается (`CLIENT_REOPEN` → `NEW`), в тему уходит уведомление, старые SLA-таймеры снимаются и заводятся заново |
| `WAITING_CLIENT` | Снимается таймер автозакрытия, статус меняется на `IN_PROGRESS` (`CLIENT_REPLY`) |
| `NEW`, `IN_PROGRESS` | Статус не меняется |

Переоткрытие выполняется **до** отправки сообщения в тему, смена на `IN_PROGRESS` —
**после** успешной отправки. Web-клиент узнаёт о новом статусе через WebSocket-событие
`status`.

Сам порядок переоткрытия описан один раз — функция `reopenTicket` в
`services/status.service.ts`. Её же зовут личные сообщения и онбординг, поэтому
каналы не могут разойтись в этом месте.

Закрытие обращения из виджета (`POST /api/chat/close`, WebSocket `close`) идёт через тот
же сервис статусов (`CLIENT_RESOLVED`), поэтому попадает в журнал событий обращения и
обновляет карточку тикета.

---

## 2. Telegram User → Support

### Сценарий: Пользователь пишет в Telegram DM

```
┌────────────────────────────┐
│  Telegram DM               │
│  (пользователь)            │
└──────────────┬─────────────┘
               │ grammy: on('message') + фильтр по типу чата
               ▼
┌────────────────────────────┐
│ bot/handlers/message.ts    │
│ privateMessageHandler()    │
└──────────────┬─────────────┘
               │ 1. Проверить частоту (checkRateLimit)
               │ 2. Отдать сообщение онбордингу, если он идёт
               │ 3. findUserByTgId(tgUserId);
               │    нет пользователя или темы → онбординг
               ▼
┌────────────────────────────┐
│ services/message.service   │
│ mirrorUserMessage()        │
└──────────────┬─────────────┘
               │ 4. Копия сообщения в тему группы
               ▼
┌────────────────────────────┐
│  Тема поддержки (Telegram) │
└──────────────┬─────────────┘
               │
               ▼
┌────────────────────────────┐
│ messageRepository.create() │
└────────────────────────────┘
               │ 5. Запись в messages_map:
               │    userId, dmMessageId, topicMessageId,
               │    direction: USER_TO_SUPPORT,
               │    channel: TELEGRAM,
               │    text + mediaFileId/mediaType/mediaDuration
               │    для вложений
```

`messageRepository.create()` сохраняет и связку идентификаторов, и содержимое:
текст сообщения либо подпись вложения. Если ни того ни другого нет, пишется
короткая заглушка по типу вложения (`[Изображение]`, `[Голосовое сообщение]`,
`[Документ]` и так далее), а `mediaFileId` хранит идентификатор файла Telegram —
по нему веб-чат открывает вложение через `/api/media/{file_id}`.

Тип вложения лежит в `mediaType` (`IMAGE`, `VOICE`, `VIDEO`, `AUDIO`, `DOCUMENT`,
`STICKER`, `ANIMATION`, `VIDEO_NOTE`). По нему история решает, чем рисовать
вложение: `IMAGE` отдаётся полем `imageUrl` и рисуется тегом `img`, `VOICE` —
полем `voiceUrl` и проигрывателем, всё остальное — полем `fileUrl` и ссылкой на
файл. Записи без типа сделаны до его появления в схеме и тоже отдаются ссылкой:
ссылка работает для любого файла. Разбор вложения и построение ссылок собраны в
`src/utils/media.ts` — им пользуются и зеркалирование, и веб-чат.
Длительность в `mediaDuration` заполняется только для голосовых.

### Формат сообщения в теме

```
Привет, нужна помощь с заказом
```

Без префикса. Если у пользователя связаны оба канала (`user.webSessionId` заполнен),
`privateMessageHandler` передаёт `mirrorUserMessage` признак `channelPrefix: 'TG'`,
и текстовое сообщение уходит в тему как `[TG] Привет, нужна помощь с заказом`.
В историю при этом попадает исходный текст, без приставки: в своём чате
пользователь должен видеть то, что написал.

---

## 3. Support → User (оба канала)

### Сценарий: Сотрудник отвечает в теме

Промежуточного маршрутизатора нет: `supportMessageHandler` строит нейтральный ответ
(`supportReplyFromTopic`) и зовёт `deliverSupportReply` из `services/reply.service.ts`.
Какие у посетителя каналы, обработчик не проверяет: сервис берёт модули каналов
из словаря `channels/index.ts` (`getVisitorChannels`) и зовёт у каждого `deliverReply`.

```
┌────────────────────────────┐
│  Тема поддержки            │
│  (ответ сотрудника)        │
└──────────────┬─────────────┘
               │ grammy: on('message') + фильтр по SUPPORT_GROUP_ID
               ▼
┌────────────────────────────┐
│ bot/handlers/support.ts    │
│ supportMessageHandler()    │
└──────────────┬─────────────┘
               │ 1. Пропустить внутренние (// и #internal)
               │ 2. findUserByTopicId(topicId)
               │ 3. deliverSupportReply(user, supportReplyFromTopic(message))
               ▼
┌────────────────────────────┐
│ services/reply.service.ts  │
│ deliverSupportReply()      │
│ 1. создаёт запись в        │
│    messages_map (одну)     │
│ 2. зовёт каналы по порядку │
│ 3. дописывает номер лички  │
└──────────────┬─────────────┘
       ┌───────┴────────────────┐
       │ сначала                │ потом
       ▼                        ▼
┌───────────────────┐   ┌────────────────────────┐
│ channels/         │   │ channels/              │
│ telegram-visitor  │   │ web-visitor            │
│ deliverReply()    │   │ deliverReply()         │
│ → Telegram DM     │   │ → http/ws/ sendToUser()│
└───────────────────┘   └────────────────────────┘
```

После доставки обработчик снимает SLA-таймеры (`cancelAllSlaTimers`) и меняет
статус: `autoChangeStatus(api, user, 'SUPPORT_REPLY')`.

### Важно: доставка в оба канала

Если у пользователя связаны Web и Telegram, ответ поддержки уходит в оба канала —
последовательно, в одном блоке `try` обработчика. Порядок и правила держит сервис:

```typescript
// src/services/reply.service.ts, deliverSupportReply
let record = await messageRepository.createWebMessage(buildRecordData(visitor.id, reply));
for (const channel of channels) {
  const result = await visitorChannels[channel].deliverReply(visitor, reply, record);
  if (!result.delivered) continue;
  delivered = true;
  if (result.messageId !== undefined) {
    record = await messageRepository.updateDmMessageId(record.id, result.messageId);
  }
}
```

Что важно понимать из этого фрагмента:

- запись истории **создаётся до отправки**, и только потом каналы получают её.
  Виджет берёт из записи номер и время (`record.id`, `record.createdAt`).
  `sendToUser` возвращает `false`, если живого соединения нет, — сообщение при этом
  уже сохранено и будет получено при переподключении (см. раздел 6);
- вложения превращаются в ссылки на собственный прокси `/api/media/{file_id}` —
  токен бота наружу не отдаётся;
- один ответ поддержки даёт **ровно одну** запись в `messages_map`: на пару
  (`user_id`, `topic_message_id`) стоит уникальный указатель. Номер сообщения в личке,
  который вернул канал, сервис дописывает в ту же запись;
- ни один канал не отправил — запись удаляется, история недоставленного не хранит.
  Если личка отправила, а виджет отказался или упал, запись остаётся;
- отказ канала — исключение: следующие каналы ответ не получают (личка упала —
  виджет не получит), исключение уходит обработчику.

---

## 4. Миграция Web → Telegram

### Сценарий: Пользователь нажимает "Продолжить в Telegram"

```
┌────────────────────────────┐
│  Chat Widget (браузер)     │
│  [кнопка Telegram]         │
└──────────────┬─────────────┘
               │ Нажатие "Продолжить в Telegram"
               ▼
┌────────────────────────────┐
│ POST /api/chat/            │
│      link-telegram         │
└──────────────┬─────────────┘
               │ services/web-chat.service → linkTelegram()
               ▼
┌────────────────────────────┐
│ webLinkTokenRepository     │
│ .create(userId)            │
└──────────────┬─────────────┘
               │ 1. Токен вида link_<32 hex>, срок жизни 1 час
               │ 2. Запись в web_link_tokens
               │ 3. Ответ: {token, telegramUrl, expiresAt}
               ▼
┌────────────────────────────┐
│ https://t.me/<BOT_USERNAME>│
│ ?start=link_<32 hex>       │
└──────────────┬─────────────┘
               │ Пользователь открывает ссылку
               ▼
┌────────────────────────────┐
│ bot/handlers/start.ts      │
│ startHandler()             │
│ → handleLinkToken()        │
└──────────────┬─────────────┘
               │ services/web-chat.service → processLinkToken()
               │ 1. findValidByToken — не истёк и не использован
               │ 2. markUsed
               │ 3. linkTelegramAccount: tgUserId в ту же запись users
               ▼
┌────────────────────────────┐
│ connection-manager         │
│ sendToUser(..., 'channel_  │
│ linked', ...)              │
└────────────────────────────┘
               │ 4. Виджет узнаёт о связывании
               │ 5. В Telegram уходят приветствие и запрос телефона
```

История в тему **не копируется**: Telegram-идентификатор дописывается в ту же запись
`users`, у которой уже есть `topicId`, поэтому переписка изначально лежит в одной теме.
Событие `channel_linked` несёт единственное поле — `telegram`.

Имя темы после связывания не меняется. Тема, созданная из виджета, называется
`Web: <первые 8 символов сессии>` (`web-chat.service.ts`), тема, созданная из Telegram, —
`<Имя> (<tgUserId>)` (`topic.service.ts`, `formatTopicName`).

### После связывания

```typescript
// Запись users теперь содержит оба идентификатора
{
  id: "user-uuid",
  webSessionId: "abc123-def456",  // Web
  tgUserId: 307865745n,           // Telegram
  topicId: 42                     // Единая тема
}
```

---

## 5. Синхронизация между каналами

### Сценарий: Пользователь пишет то в Web, то в Telegram

```
Хронология:
─────────────────────────────────────────────────────────────►

[WEB] 10:00  "Здравствуйте"
        │
        └──► Тема: "[WEB] Здравствуйте"

[TG]  10:01  "Продолжаю с телефона"
        │
        └──► Тема: "[TG] Продолжаю с телефона"

[SUPP] 10:02 "Добрый день!"
        │
        ├──► Telegram DM: "Добрый день!"
        └──► Chat Widget: "Добрый день!"

[WEB] 10:03  "Как оформить возврат?"
        │
        └──► Тема: "[WEB] Как оформить возврат?"
```

### Вид темы в группе поддержки

```
┌─────────────────────────────────────────────────────┐
│  Тема: "Web: abc12345"                              │
├─────────────────────────────────────────────────────┤
│  [WEB] Здравствуйте                                 │
│  [TG] Продолжаю с телефона                          │
│  Поддержка: Добрый день!                            │
│  [WEB] Как оформить возврат?                        │
└─────────────────────────────────────────────────────┘
```

---

## 6. Offline Message Delivery

### Сценарий: Web-пользователь offline, поддержка отвечает

```
┌────────────────────────────┐
│  Тема поддержки            │
│  (ответ сотрудника)        │
└──────────────┬─────────────┘
               │
               ▼
┌────────────────────────────┐
│ bot/handlers/support.ts    │
│ supportMessageHandler()    │
└──────────────┬─────────────┘
               │ 1. deliverSupportReply() — запись попадает
               │    в messages_map до отправки в каналы
               │ 2. web-visitor.deliverReply() → sendToUser(...)
               │
               ├── соединение есть ──► отдаётся сразу, вернёт true
               │
               └── соединения нет ──► вернёт false, сообщение
                                       остаётся только в базе

┌─────────────────────────────────────────────────────┐
│  При переподключении:                                │
│                                                      │
│  1. Виджет открывает /ws/chat                        │
│  2. GET /api/chat/history?after=<lastMessageId>      │
│  3. Возвращаются сообщения, пришедшие после разрыва  │
│  4. Виджет показывает пропущенное                    │
└─────────────────────────────────────────────────────┘
```

Соединения, молчавшие дольше 5 минут, закрываются по расписанию
(`cleanupInactiveConnections` в `connection-manager.ts`), поэтому длинный простой
всегда заканчивается переподключением и дозагрузкой истории.

---

## 7. Typing Indicators

### Web → Тема поддержки

```
Chat Widget                   Тема поддержки
    │                              │
    │ {"type":"typing",            │
    │  "data":{"isTyping":true}}   │
    │─────────────────────────────►│ бот показывает "печатает"
    │                              │
```

`handleTyping` в `http/ws/handler.ts` пересылает признак только при
`isTyping: true` и вызывает `bot.api.sendChatAction(SUPPORT_GROUP_ID, 'typing',
{ message_thread_id })`. Telegram сам гасит индикатор через несколько секунд,
отдельного сообщения о прекращении печати нет.

### Support → Chat Widget

Нет и не планируется. Telegram не сообщает боту, что сотрудник набирает текст в
теме, — источника данных для индикатора не существует. Поэтому в направлении
сервер → виджет типа `typing` нет ни в `http/ws/types.ts`, ни в виджете.

---

## Error Handling

### Разрыв WebSocket

`http/ws/websocket.ts` снимает соединение с учёта и при штатном закрытии, и при
ошибке:

```typescript
socket.on('close', (code: number, reason: Buffer) => {
  removeConnection(sessionId);
  logger.info({ sessionId, code, reason: reason.toString() }, 'WebSocket client disconnected');
});

socket.on('error', (error: Error) => {
  logger.error({ error, sessionId }, 'WebSocket error');
  removeConnection(sessionId);
});
```

Сообщения при этом остаются в `messages_map` и подтягиваются при переподключении
через `GET /api/chat/history`.

### Сбой доставки ответа поддержки

Весь блок доставки в `supportMessageHandler` обёрнут в один `try/catch`. В `catch`
ошибка уходит в Sentry через `captureError`, а сотруднику отвечают прямо в теме:

```typescript
// src/bot/handlers/support.ts
catch (error) {
  captureError(error, { topicId, userId: user.id, action: 'deliverSupportReply' });

  if (isBotBlockedError(error)) {
    // GrammyError, код 403, описание содержит 'blocked by the user'
    logger.warn({ topicId, userId: user.id }, 'Bot blocked by user');
    await ctx.reply(messages.support.botBlocked, { message_thread_id: topicId });
  } else {
    logger.error({ error, topicId, userId: user.id }, 'Failed to deliver support reply');
    await ctx.reply(messages.support.deliveryFailed, { message_thread_id: topicId });
  }
}
```

Отдельной пометки «бот заблокирован» в базе нет — сотрудник узнаёт об этом только
из сообщения в теме.
