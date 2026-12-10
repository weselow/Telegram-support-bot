import type { Account } from '../generated/prisma/client.js';
import { getServiceBot } from '../bot/service-bot.js';
import { telegramErrorFields, withDeadline } from '../bot/telegram-calls.js';
import { env } from '../config/env.js';
import { formatMessage, messages } from '../config/messages.js';
import { logger } from '../utils/logger.js';

/**
 * Сообщения служебного бота о доступе к кабинету: заявителю — решение по нему,
 * владельцам сервиса — новая заявка. Текст без parse_mode: в нём данные,
 * которые ввёл заявитель. Не дошло — warn, а решение остаётся в силе:
 * человек мог ни разу не открыть бота, и Telegram ему писать не даст.
 */

/** Решение, о котором бот сообщает заявителю */
export type AccessDecision = 'approved' | 'rejected' | 'blocked' | 'unblocked';

/** Сообщение в личку от служебного бота; false — не отправлено */
async function sendServiceMessage(
  chatId: bigint,
  text: string,
  accountId: number
): Promise<boolean> {
  const bot = getServiceBot();
  if (!bot) {
    logger.warn({ accountId }, 'Service bot message not sent: bot is not running');
    return false;
  }
  try {
    await withDeadline((signal) => bot.api.sendMessage(Number(chatId), text, undefined, signal));
    return true;
  } catch (error) {
    logger.warn({ accountId, ...telegramErrorFields(error) }, 'Service bot message not delivered');
    return false;
  }
}

/** Сообщить владельцу аккаунта о решении; false — не дошло или писать некуда */
export async function notifyAccessDecision(
  account: Pick<Account, 'id' | 'tgUserId'>,
  decision: AccessDecision
): Promise<boolean> {
  if (account.tgUserId === null) {
    logger.info({ accountId: account.id }, 'Access decision not sent: account never signed in');
    return false;
  }
  return sendServiceMessage(account.tgUserId, messages.serviceBot[decision], account.id);
}

/** Как назвать заявителя в сообщении: имя и @имя, иначе номер аккаунта */
function applicantLabel(account: Pick<Account, 'id' | 'name' | 'tgUsername'>): string {
  const parts = [account.name, account.tgUsername ? `@${account.tgUsername}` : null];
  const label = parts.filter((part) => part !== null && part !== '').join(', ');
  return label || `аккаунт №${String(account.id)}`;
}

/** Новая заявка — всем владельцам сервиса; true — дошла до всех */
export async function notifyNewApplication(
  account: Pick<Account, 'id' | 'name' | 'tgUsername'>,
  application: { site: string; note: string | null }
): Promise<boolean> {
  const text = formatMessage(messages.serviceBot.newApplication, {
    who: applicantLabel(account),
    site: application.site,
    note: application.note ?? messages.serviceBot.noNote,
  });
  const sent = await Promise.all(
    env.SERVICE_OWNER_TG_IDS.map((ownerTgId) => sendServiceMessage(ownerTgId, text, account.id))
  );
  return sent.every(Boolean);
}
