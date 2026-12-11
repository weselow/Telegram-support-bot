# 2026-12-12 · Два красных интеграционных теста на saas (Telegram-support-bot-061)

Что сделано. admin-projects.integration.test.ts:116 устарел: поле `bot` в ответе мастера
добавлено намеренно в 9u9.7.2 (f7fa046, «шаг мастера Бот»), в ожидание дописано `bot: null`.
chat-project.integration.test.ts:99 вскрыл ошибку кода: `recordForeignOrigin`
(src/http/utils/widget-project.ts) бросала исключение наружу, и отказ чужому сайту превращался
из 403 в 500 (в тесте бросала неполная подмена rate-limit.service без `checkKeyRateLimit`).
Теперь `recordForeignOrigin` ловит сбой сама (журнал и Sentry, action recordForeignOrigin),
отказ 403 или закрытие веб-сокета уходят всегда. Подмена в интеграционном тесте дополнена
`checkKeyRateLimit`, чтобы тест проходил настоящий путь записи, а не путь сбоя.

Что проверять первым при поломке: журнал «Failed to record foreign widget origin».
Не тронуто: остальные подмены rate-limit.service в тестах.
