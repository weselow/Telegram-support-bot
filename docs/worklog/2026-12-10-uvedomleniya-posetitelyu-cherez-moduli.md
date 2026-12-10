# Уведомления посетителю через модули каналов (К4)

Смена статуса (status.service.ts, handlers/callback.ts), автозакрытие (jobs/autoclose.worker.ts) и привязка Telegram к веб-сессии (handlers/start.ts) больше не проверяют канал посетителя и не зовут sendToUser / bot.api.sendMessage. Вместо этого они зовут notifyVisitorChannels из src/channels/notify.ts: функция берёт каналы посетителя из getVisitorChannels, вызывает у каждого нужную необязательную функцию модуля (notifyStatusChanged, notifyAutoclosed, notifyChannelLinked) и пропускает канал, у которого её нет. Сбой одного канала не мешает остальным и не прерывает смену статуса: он уходит в logger.error и captureError (поля userId, channel, action).

Поведение для посетителя то же: виджет получает событие status и channel_linked, личка получает текст об автозакрытии, остальное пропускается. Отличие одно, в журнале: отказ лички при автозакрытии теперь пишется как error (был warn), а у смены статуса появился captureError.

Находка: при автозакрытии виджет не получает событие status — воркер меняет статус сам и виджету ничего не отправляет, как и до этой правки. Не исправлено, заведена отдельная задача.

Что проверять первым при поломке: src/channels/notify.ts и функции notify* в telegram-visitor.ts / web-visitor.ts. Не тронуто: обновление карточки обращения и проверки cardMessageId (К5б), vitest.config.ts — callback.ts и autoclose.worker.ts теперь с тестами, но всё ещё в списке исключений из покрытия.
