-- Удаление проекта уносит его обращения, а за ними каскадом историю,
-- переписку (messages_map) и ссылки входа (web_link_tokens). Журнал проекта
-- (project_events) уходит по своему project_id.
ALTER TABLE "users" DROP CONSTRAINT "users_project_id_fkey";

ALTER TABLE "users" ADD CONSTRAINT "users_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
