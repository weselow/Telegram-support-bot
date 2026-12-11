/** Токен бота: номер бота, двоеточие и секрет из латиницы, цифр, _ и - (как на сервере) */
const BOT_TOKEN_PATTERN = /^\d{5,20}:[A-Za-z0-9_-]{30,64}$/

/** Похоже ли на токен бота, как его присылает @BotFather */
export function isBotToken(value: string): boolean {
  return BOT_TOKEN_PATTERN.test(value.trim())
}
