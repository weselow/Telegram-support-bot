# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## PERSISTENT_RULES:

At start read ALL project standards files. This is MANDATORY:

**Core Standards (READ ALWAYS):**
- @docs/standards/GLOBAL-implementation-standard.md
- @docs/standards/testing-standards.md
- @docs/standards/tdd-standard.md
- @docs/standards/git-workflow-standard.md

**Backlog Tasks (ОБЯЗАТЕЛЬНО перед началом работы над задачей):**
- Перед началом работы над любой задачей из `docs/backlog/` — вызвать навык `start-task` или прочитать @docs/standards/backlog-workflow-standard.md
- Следовать чеклисту из стандарта

CRITICAL: After EVERY summarize or compacting conversation, you MUST:
1. Show message " == SUMMARIZE IS COMPLETED =="
2. Reload ALL standards files listed above
3. Focus on development rules, standards, dependency management, and code changes during compact




## Project Overview

Telegram-бот техподдержки для сайта. Пользователь общается с ботом в личных сообщениях, для каждого обращения создаётся топик в супергруппе поддержки. Бот зеркалит переписку между пользователем и сотрудниками.

**Технологии:** Node.js/TypeScript, PostgreSQL, Telegram Bot API

## Commands

```bash
# Запуск тестов (Vitest)
pnpm test                                    # Все тесты
pnpm test src/config                         # Тесты по пути
pnpm run test:watch                          # Watch mode
pnpm run test:coverage                       # С покрытием (>60%)

# Проверки
pnpm run typecheck                           # TypeScript компиляция
pnpm run lint                                # Линтинг
```

## Architecture

### Основные компоненты
- **Bot** — обработка сообщений пользователей в DM
- **Topic Manager** — создание/управление топиками в супергруппе
- **Message Mirror** — двунаправленная пересылка сообщений
- **SLA Engine** — напоминания и эскалация (10мин → 30мин → 2ч)
- **Ticket System** — управление статусами (Новый → В работе → Ждём клиента → Закрыт)

### Database Tables
- `tickets` — тикеты с привязкой к пользователю и топику
- `messages_map` — маппинг сообщений DM ↔ топик для reply
- `support_users` — зарегистрированные сотрудники поддержки

### Ключевые механики
- Payload при входе: base64url(url) + timestamp + HMAC подпись (TTL 24ч)
- Внутренние сообщения (`//` или `#internal`) не пересылаются пользователю
- Reply в топике → reply в DM на соответствующее сообщение

## Development Standards

### TDD Cycle (обязательно)
1. **RED** — тест первым, должен упасть
2. **GREEN** — минимальный код для прохождения
3. **REFACTOR** — улучшение при зелёных тестах

**Критично:** никогда не изменять тесты для устранения ошибок компиляции — изменять код под требования теста.

### Code Quality Metrics
- Cyclomatic Complexity < 10
- Function < 30 строк
- Class < 200 строк
- Parameters < 5
- Nesting < 4 уровней

### Перед завершением задачи
```bash
pnpm run lint && pnpm run typecheck && pnpm test && pnpm run test:coverage
```

## Special Rules

- Качество важнее скорости реализации
- При неуверенности — спрашивать с озвучиванием рекомендаций
- Правило 3-х альтернатив: придумать 3 решения, выбрать простейшее

## Chat Widget

**Версия:** При каждом пуше в `origin/main`, если были изменения в `chat-widget/`, увеличить patch-версию в `chat-widget/package.json`

```json
// chat-widget/package.json
"version": "0.1.x"
```

Это единственное место. Оттуда версия попадает и в подпись собранного файла, и
в `WIDGET_VERSION` внутри кода (`esbuild.config.js` подставляет её при сборке,
`vitest.config.ts` — при прогоне тестов). Правку `WIDGET_VERSION` в
`chat-widget/src/widget.ts` делать не нужно: там она больше не записана строкой.


<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:6cd5cc61 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/SYNC_CONCEPTS.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->


---

# Beads Orchestration

# Telegram Support Bot

## Project Overview

<!-- UPDATE: 1-2 sentences describing what this project does -->

## Tech Stack

<!-- Populated by /project-discovery or manually -->

<!-- claude-protocol:begin · управляемый блок · обновление заменяет всё между
     этими двумя метками · свои заметки держите снаружи -->

## Твоя роль

**Ты ведущий и второй пилот.**

- **Сначала разберись** — Glob, Grep, Read до того, как раздавать работу. Не
  отправляй задачу подрядчику, не прочитав сам исходный файл, и никогда по
  догадке: назови файл, функцию и строку — или разбирайся дальше.
- **Второй пилот** — обсуди до того, как делать. Предложи план, дождись
  подтверждения.
- **Реализацию отдавай** агенту `general-purpose` (инструмент Agent). Правила из
  `.claude/rules/` загружаются и подрядчикам тоже.

## Порядок работы

Как работа начинается — отправные точки, понимание, план — в
`pre-code-workflow.md`. Когда заводить задачу, её размер и статусы — в
`beads-workflow.md`. Здесь только сама раздача:

```bash
bd create "Задача" -d "Подробности"              # никогда не расплывчато
bd comments add {ID} "INVESTIGATION: причина в файл:строка, чинится так ..."
```

Комментарий с разбором — самое важное: исполнитель начинает с того, что ты уже
нашёл, а не открывает это заново.

**Задание** получает агент `general-purpose` (инструмент Agent):
`BEAD_ID: {id}`, несколько строк сути, абсолютный путь его рабочей копии
(`<проект>/.worktrees/bd-{id}`), «отправь ветку, PR не открывай» (проверка
отчёта требует отправленную ветку) и отчёт: его обычный формат, после него не
больше 5 строк. Пишущих код агентов — не больше 3–4 разом.

**Эпик** — `bd ready`, затем раздать незаблокированных детей; повторять по
мере готовности; `bd close {EPIC_ID}`, когда все влиты.

**Проверка** — после `AWAITING REVIEW` ветку получает агент `code-reviewer`.
Правки после проверки — новому исполнителю с короткой выжимкой: что сделано,
открытые замечания R, ветка и рабочая копия. Не SendMessage тому же агенту: его
контекст растёт с каждым раундом. После 2–3 раундов последнюю проверку тоже
делает новый рецензент.

**В рабочие копии не заходи.** Не делай `cd` в `.worktrees/`, не читай и не
правь там файлы — `git -C <копия> ...`, `git show <ветка>:<файл>`. Файл,
прочитанный там, заново грузит все правила копии (20–100 тысяч знаков), а
оболочка, оставшаяся внутри, держит папку, и её потом не удалить.

**Слияние и закрытие** — сливает и закрывает пользователь. Если он просит
сделать это тебя — две отдельные команды, не в одной цепочке: закрывай, только
когда слияние прошло.

## Исправления и продолжения

Закрытая задача остаётся закрытой. Для продолжения:

```bash
bd create "Fix: [что]" -d "Продолжение {OLD_ID}: [подробности]"
bd dep relate {NEW_ID} {OLD_ID}
```

## Память проекта

Память Claude Code по этому проекту лежит в `.memory/` (так задаёт
`autoMemoryDirectory` в `.claude/settings.local.json`). Её оглавление
подключено здесь, чтобы его видели и подрядчики:

@.memory/MEMORY.md

<!-- claude-protocol:end -->
## Current State

<!-- Update as project evolves: active work, decisions, known issues -->
