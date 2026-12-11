-- Порядок доменов проекта — как их ввёл владелец: первый введённый основной.
-- Имеющимся записям место проставляется по времени добавления, затем по имени.
ALTER TABLE "project_domains" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

UPDATE "project_domains" AS d
SET "position" = ranked.position
FROM (
  SELECT "id", (ROW_NUMBER() OVER (PARTITION BY "project_id" ORDER BY "created_at", "domain") - 1)::INTEGER AS position
  FROM "project_domains"
) AS ranked
WHERE d."id" = ranked."id";
