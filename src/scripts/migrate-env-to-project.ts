/**
 * Перенос бота, группы, доменов и часового пояса из окружения в проект №1.
 *
 *   node dist/scripts/migrate-env-to-project.js [--owner-tg-id=<номер>] [--force]
 *   pnpm run migrate:env-to-project -- [--owner-tg-id=<номер>] [--force]
 *
 * Запускается вручную при выкатке, повторный запуск безопасен (см. env-to-project.ts).
 * Код выхода: 0 — всё перенесено или уже было; 1 — есть расхождения, не
 * перезаписанные без --force, или перенос упал.
 *
 * Это команда для человека у консоли, поэтому итог печатается обычным текстом
 * в stdout, а не журналом: в журнал он ничего не добавил бы, а читать JSON
 * построчно у консоли неудобно. Токен не печатается нигде.
 */

import { env } from '../config/env.js';
import { disconnectDatabase } from '../db/client.js';
import { migrateEnvToProject, parseEnvToProjectArgs } from './env-to-project.js';

function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function main(): Promise<number> {
  try {
    const args = parseEnvToProjectArgs(process.argv.slice(2));
    const report = await migrateEnvToProject({
      ...args,
      source: {
        botToken: env.BOT_TOKEN,
        botUsername: env.BOT_USERNAME,
        supportGroupId: env.SUPPORT_GROUP_ID,
        allowedOrigins: env.ALLOWED_ORIGINS,
        timezone: env.DISPLAY_TIMEZONE,
      },
    });

    report.done.forEach(print);
    if (report.warnings.length > 0) {
      print('\nПредупреждения — перенос это не остановило:');
      report.warnings.forEach(print);
    }
    if (report.conflicts.length === 0) {
      print('Готово.');
      return 0;
    }
    print('\nРасхождения — в базе уже другое значение, оно оставлено:');
    report.conflicts.forEach(print);
    print('Проверьте их; перезаписать значениями из окружения — запуск с --force.');
    return 1;
  } catch (error) {
    // Только текст ошибки: стек и поля ошибки Prisma здесь ничего не дают
    process.stderr.write(
      `Перенос не выполнен: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  } finally {
    await disconnectDatabase();
  }
}

process.exitCode = await main();
