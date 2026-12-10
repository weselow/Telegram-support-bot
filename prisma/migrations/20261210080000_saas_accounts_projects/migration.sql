-- Сервис для многих владельцев: аккаунты, проекты, домены, связка с Telegram,
-- журнал проекта, настройки сервиса. Всё нынешнее становится проектом №1 аккаунта №1.
--
-- Токен бота, имя бота, группа и домены проекта №1 здесь НЕ заполняются: миграция —
-- чистый SQL и не видит окружения. Их перенесёт из окружения повторно-безопасный
-- скрипт задачи 9u9.4.2 (там же — шифрование токена и Telegram-номер владельца).
--
-- Prisma выполняет файл одной командой, PostgreSQL — одной неявной транзакцией:
-- сбой на любом шаге откатывает всю миграцию.

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('PENDING', 'APPROVED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "TelegramConnectionStatus" AS ENUM ('ACTIVE', 'TOKEN_REVOKED', 'GROUP_LOST');

-- CreateEnum
CREATE TYPE "ProjectEventSeverity" AS ENUM ('INFO', 'WARNING', 'ERROR');

-- CreateEnum
CREATE TYPE "ProjectEventKind" AS ENUM ('BOT', 'GROUP', 'WIDGET', 'DELIVERY', 'SETTINGS');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');

-- CreateTable
CREATE TABLE "accounts" (
    "id" SERIAL NOT NULL,
    "tg_user_id" BIGINT,
    "tg_username" TEXT,
    "name" TEXT,
    "status" "AccountStatus" NOT NULL DEFAULT 'PENDING',
    "request_site" TEXT,
    "request_note" TEXT,
    "last_login_at" TIMESTAMP(3),
    "project_limit" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id"),
    -- @имя хранится в одном виде: нижний регистр, без @ — иначе поиск при входе промахнётся
    CONSTRAINT "accounts_tg_username_normalized" CHECK ("tg_username" = lower("tg_username") AND "tg_username" NOT LIKE '@%')
);

-- CreateTable
CREATE TABLE "projects" (
    "id" SERIAL NOT NULL,
    "account_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "timezone" TEXT,
    "sla_first_reminder_minutes" INTEGER,
    "sla_second_reminder_minutes" INTEGER,
    "sla_escalation_minutes" INTEGER,
    "autoclose_days" INTEGER,
    "escalation_tg_user_id" BIGINT,
    "widget_settings" JSONB,
    "texts" JSONB,
    "wizard_steps" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id"),
    -- Один вид ключа у всех проектов — его проверяет виджет и показывает строка вставки
    CONSTRAINT "projects_public_key_format" CHECK ("public_key" ~ '^pk_[0-9a-f]{32}$')
);

-- CreateTable
CREATE TABLE "project_domains" (
    "id" TEXT NOT NULL,
    "project_id" INTEGER NOT NULL,
    "domain" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telegram_connections" (
    "id" TEXT NOT NULL,
    "project_id" INTEGER NOT NULL,
    "bot_id" BIGINT NOT NULL,
    "bot_username" TEXT NOT NULL,
    "bot_name" TEXT,
    "bot_token_encrypted" TEXT NOT NULL,
    "webhook_secret" TEXT NOT NULL,
    "group_id" BIGINT,
    "group_title" TEXT,
    "group_linked_at" TIMESTAMP(3),
    "group_linked_by_tg_user_id" BIGINT,
    "status" "TelegramConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "status_changed_at" TIMESTAMP(3),
    "link_code" TEXT,
    "link_code_expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telegram_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_events" (
    "id" TEXT NOT NULL,
    "project_id" INTEGER NOT NULL,
    "severity" "ProjectEventSeverity" NOT NULL,
    "kind" "ProjectEventKind" NOT NULL,
    "code" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "user_id" TEXT,
    "repeat_count" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "texts" JSONB,
    "substitutions" JSONB,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_settings_pkey" PRIMARY KEY ("id"),
    -- Ровно одна строка: правило базы, а не соглашение
    CONSTRAINT "service_settings_single_row" CHECK ("id" = 1)
);

-- Настройки сервиса: ровно одна строка
INSERT INTO "service_settings" ("id", "updated_at") VALUES (1, CURRENT_TIMESTAMP);

-- Аккаунт №1 (нынешний владелец) и проект №1. Номер владельца заполнит скрипт 9u9.4.2.
INSERT INTO "accounts" ("id", "status", "updated_at")
VALUES (1, 'APPROVED', CURRENT_TIMESTAMP);

-- Публичный ключ — 'pk_' и 32 шестнадцатеричных знака: начало sha256 от двух случайных
-- uuid (gen_random_uuid и sha256 встроены в PostgreSQL 13+, расширения не нужны)
INSERT INTO "projects" ("id", "account_id", "name", "public_key", "updated_at")
VALUES (
  1, 1, 'Проект 1',
  'pk_' || left(encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'), 32),
  CURRENT_TIMESTAMP
);

-- id вставлены явно — сдвигаем счётчики, чтобы следующий аккаунт и проект получили №2
SELECT setval(pg_get_serial_sequence('"accounts"', 'id'), (SELECT MAX("id") FROM "accounts"));
SELECT setval(pg_get_serial_sequence('"projects"', 'id'), (SELECT MAX("id") FROM "projects"));

-- AlterTable: отметка доставки; признак заметки для своих и автор-сотрудник.
-- is_internal с DEFAULT false — PostgreSQL 11+ добавляет такой столбец без переписи таблицы
ALTER TABLE "messages_map" ADD COLUMN     "author_name" TEXT,
ADD COLUMN     "author_tg_user_id" BIGINT,
ADD COLUMN     "delivery_error" TEXT,
ADD COLUMN     "delivery_status" "DeliveryStatus",
ADD COLUMN     "is_internal" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: project_id сначала без NOT NULL — заполняем, потом запрещаем пустое
ALTER TABLE "users" ADD COLUMN     "contact_received_at" TIMESTAMP(3),
ADD COLUMN     "lead_handled_at" TIMESTAMP(3),
ADD COLUMN     "project_id" INTEGER;

UPDATE "users" SET "project_id" = 1;

ALTER TABLE "users" ALTER COLUMN "project_id" SET NOT NULL;

-- Время появления контакта у накопленных посетителей. Точный момент нигде не записан:
-- Telegram — время создания обращения; телефон без Telegram — первое событие
-- PHONE_UPDATED, а если его нет — время создания обращения.
UPDATE "users" u SET "contact_received_at" = COALESCE(
  CASE WHEN u."tg_user_id" IS NULL THEN (
    SELECT MIN(e."created_at") FROM "ticket_events" e
    WHERE e."user_id" = u."id" AND e."event_type" = 'PHONE_UPDATED'
  ) END,
  u."created_at"
)
WHERE u."tg_user_id" IS NOT NULL OR u."phone" IS NOT NULL;

-- Уникальность номера посетителя в Telegram и номера темы — в пределах проекта
-- DropIndex
DROP INDEX "users_tg_user_id_key";

-- DropIndex
DROP INDEX "users_topic_id_key";

-- CreateIndex
CREATE UNIQUE INDEX "users_project_id_tg_user_id_key" ON "users"("project_id", "tg_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_project_id_topic_id_key" ON "users"("project_id", "topic_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tg_user_id_key" ON "accounts"("tg_user_id");

-- CreateIndex
CREATE INDEX "accounts_tg_username_idx" ON "accounts"("tg_username");

-- CreateIndex
CREATE UNIQUE INDEX "projects_public_key_key" ON "projects"("public_key");

-- CreateIndex
CREATE INDEX "projects_account_id_idx" ON "projects"("account_id");

-- CreateIndex
CREATE INDEX "project_domains_domain_idx" ON "project_domains"("domain");

-- CreateIndex
CREATE UNIQUE INDEX "project_domains_project_id_domain_key" ON "project_domains"("project_id", "domain");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_connections_project_id_key" ON "telegram_connections"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_connections_bot_id_key" ON "telegram_connections"("bot_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_connections_group_id_key" ON "telegram_connections"("group_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_connections_link_code_key" ON "telegram_connections"("link_code");

-- CreateIndex
CREATE INDEX "project_events_project_id_last_occurred_at_idx" ON "project_events"("project_id", "last_occurred_at");

-- CreateIndex
CREATE INDEX "project_events_last_occurred_at_idx" ON "project_events"("last_occurred_at");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_domains" ADD CONSTRAINT "project_domains_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_connections" ADD CONSTRAINT "telegram_connections_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_events" ADD CONSTRAINT "project_events_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_events" ADD CONSTRAINT "project_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;