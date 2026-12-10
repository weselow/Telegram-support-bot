-- Приём обращений с любых сайтов, без проверки домена. Нужен проекту №1: на
-- боевой ALLOWED_ORIGINS содержит *, и без признака проверка домена по базе
-- оставила бы проекту только перечисленные домены. Ставит его команда переноса
-- migrate:env-to-project.
ALTER TABLE "projects" ADD COLUMN "allow_any_origin" BOOLEAN NOT NULL DEFAULT false;
