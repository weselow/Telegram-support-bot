# DellShop Live Chat Widget

> Встраиваемый виджет чата для поддержки клиентов на сайтах заказчиков

## Обзор

Независимый JavaScript-виджет для живого чата с поддержкой. Работает через WebSocket для real-time обмена сообщениями, поддерживает интеграцию с Telegram.

## Ключевые особенности

- **Независимый скрипт** - не требует React/Next.js, работает на любом сайте
- **Два варианта дизайна** - floating modal и full-height drawer
- **Real-time** - WebSocket подключение для мгновенных сообщений
- **Telegram интеграция** - продолжение диалога в Telegram
- **Offline режим** - форма обратной связи когда операторы недоступны
- **Cookie сессия** - автоматическое сохранение истории между визитами
- **Минимальный размер** - цель ~15-20KB gzipped
- **Lazy loading** - не блокирует загрузку страницы

## Быстрый старт

### Простое подключение

```html
<!-- В конце <body> -->
<script src="https://chat.example.com/chat-widget/chat-widget.js" async></script>
```

Адреса сервера виджет определяет сам — по тому адресу, откуда загружен его скрипт.
Из ссылки выше получаются:

| Настройка | Значение |
|-----------|----------|
| `apiUrl` | `https://chat.example.com` |
| `wsUrl` | `wss://chat.example.com/ws/chat` |
| `baseUrl` (стили) | `https://chat.example.com/chat-widget` |

Поэтому переезд на другой домен — это правка одной строки на сайте, пересобирать
виджет не нужно. Никакого адреса сервера в сборке нет. Если тег скрипта найти не
удалось и адреса не заданы иначе, виджет не запускается и один раз пишет в консоль
браузера, что случилось и как чинить. Самая частая причина — плагин кэширования на
сайте склеил скрипт виджета с остальными в один файл; такому плагину нужно запретить
трогать этот скрипт.

Порядок приоритетов, от низшего к высшему:
адрес скрипта → `window.DellShopChatConfig` → параметры ссылки → `data`-атрибуты.

### Ключ проекта

```html
<script src="https://chat.example.com/chat-widget/chat-widget.js" data-key="pk_…" async></script>
```

`data-key` — публичный ключ проекта из кабинета. Виджет добавляет его параметром
`key` ко всем запросам к серверу и к адресу веб-сокета, по нему сервер узнаёт проект.
Без ключа запросы идут в проект №1 (старая строка вставки). При загрузке страницы
виджет шлёт сигнал «я на связи» (`POST /api/chat/presence`): сервер запоминает, когда
и на каком сайте виджет проекта видели в последний раз. Если сервер такого ключа не
знает (404 `WIDGET_KEY_UNKNOWN`), кнопка чата не появляется, а в консоли браузера
одно предупреждение.

### С настройками

```html
<script
  src="https://chat.example.com/chat-widget/chat-widget.js"
  data-variant="drawer"
  data-position="bottom-right"
  async
></script>
```

Если в разметку сайта нельзя добавить `data`-атрибуты (например, админка хранит
только адрес), те же настройки задаются параметрами ссылки:

```html
<script src="https://chat.example.com/chat-widget/chat-widget.js?variant=drawer&theme=chatgpt" async></script>
```

### Программная инициализация

```html
<script src="https://chat.example.com/chat-widget/chat-widget.js" async></script>
<script>
  window.DellShopChatConfig = {
    variant: 'auto',           // 'modal' | 'drawer' | 'auto'
    position: 'bottom-right',  // 'bottom-right' | 'bottom-left'
    responsive: {
      mobile: 'drawer',
      desktop: 'modal'
    },
    theme: {
      brandColor: '#1e3a8a'
    }
  }
</script>
```

## Документация

- [Архитектура](./architecture.md) - технические решения и структура
- [Варианты дизайна](./design-variants.md) - modal vs drawer
- [API интеграция](./api-integration.md) - работа с бекендом
- [Backend API спецификация](./backend-api-spec.md) - WebSocket/HTTP протокол
- [Стилизация](./styling.md) - кастомизация внешнего вида
- [TODO / Тех. долг](./TODO.md) - открытые вопросы и задачи

## Визуальные превью

- `../mockup.html` - превью floating modal варианта
- `../mockup-drawer.html` - превью full-height drawer варианта

## Разработка

```bash
# Установка зависимостей
cd chat-widget
npm install

# Разработка с hot-reload
npm run dev

# Сборка для production
npm run build

# Запуск тестов
npm test
```

## Статус проекта

**Фаза**: Проектирование (Phase 4)
**Версия**: 0.1.0-design

## Связанные документы

- Оригинал API спецификации: `docs/widget-developer-guide.md` (в корне проекта)
