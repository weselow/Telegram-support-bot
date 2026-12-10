# Стол поддержки проекта в сервисах сотрудников (9u9.5.3.2)

Группа поддержки больше не берётся из `env.SUPPORT_GROUP_ID` ни в одном сервисе. Сервисы стороны сотрудников — `showToSupport` и `editMirroredUserMessage` (`message.service.ts`), `sendTicketCard`, `updateTicketCard`, `openSupportTicket` (`topic.service.ts`), `autoChangeStatus`, `reopenTicket` (`status.service.ts`), `acceptVisitorMessage`, `getGroupAdmins` — принимают «стол поддержки» `SupportDesk = { api, projectId, groupId }` (`src/services/support-desk.ts`) вместо отдельного `api`. Один способ на все сервисы: бот и группа всегда приходят вместе, перепутать бота одного проекта с группой другого негде.

Откуда стол. Обработчики лички — `supportDeskOf(ctx)` (`src/bot/context.ts`): null, если у проекта нет группы, и обработчик отказывает, как и раньше (личка — «технические проблемы», онбординг — `ticketCreateError`). Обработчики группы (`callback.ts`, `support.ts`) — `requireSupportDesk(ctx)`: они получают обновления только из группы проекта, так что отсутствие группы там — ошибка регистрации, и она падает в `bot.catch`. Веб-чат и фоновые задачи — `getSupportDesk(projectId)` из `src/bot/bot-registry.ts` по проекту посетителя: null, если бот проекта не запущен или группы нет. Группа берётся на момент запуска бота, как у его обработчиков. Веб-чат без стола пишет warn и бросает `Support desk unavailable` — посетитель получает ошибку, как при потерянной группе. Задачи SLA и автозакрытия без стола пропускаются с warn.

Исключение одно: посетитель сам закрывает обращение кнопкой в личке, а группы у проекта нет. Так было и раньше — обращение закрывается, заметки в теме нет; поэтому `autoChangeStatus` принимает `SupportDesk | null` и при null не трогает карточку (warn).

Что проверять первым при поломке: ошибка `Support desk unavailable` в веб-чате или warn «project support desk unavailable» в задачах — бот проекта не поднялся при старте (журнал «Project bot ready» / «bot not started») или у связки нет `groupId`. Группу привязали после запуска — реестр о ней не знает до перезапуска.

Не тронуто: `channels/telegram-visitor.ts`, `bot-info.service.ts`, `ws/handler.ts` (задача 9u9.5.3.3) — они ещё ходят через общий `bot` из `bot.ts`, а `ws/handler.ts` шлёт «печатает» в `env.SUPPORT_GROUP_ID`; маршруты `src/http/routes`; остальная переделка фоновых задач — 9u9.5.4. Интеграционный тест веб-сокета подменяет `getSupportDesk` тем же заглушённым ботом.

## Правки по рецензии, раунд 1

- R1: в `src/index.ts` обработчики очередей запускаются после `startBots` и
  останавливаются до `stopBots` — задача, взятая сразу после выкатки, находит стол
  поддержки своего проекта. Тест порядка — `src/__tests__/index.test.ts`.
  Автозакрытие без стола теперь всё равно закрывает обращение и сообщает посетителю;
  карточку и тему не трогает, пишет warn (`notifySupportDesk` в
  `autoclose.worker.ts`). SLA без стола — пропуск с warn, как было: напоминать некуда.
- R2: описание `desk null` перенесено к `autoChangeStatus`.
- R3: локальная функция веб-чата переименована в `findDeskForVisitor`.
- R4: закрытие из виджета без стола ведёт себя как в личке — обращение закрывается,
  заметка в тему не пишется, warn.
- R5: строка о `SupportDesk` в `.claude/rules/project-conventions.md` (Architecture).

Первым при поломке смотреть порядок в `src/index.ts`: задачи очередей, сработавшие
до `startBots`, получают null-стол.
