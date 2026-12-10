/**
 * Невидимые и управляющие знаки в строке, которую человек вводит одной строкой
 * или короткой заметкой: C0, DEL, C1 (Cc), знаки форматирования и смены
 * направления текста (Cf: U+200B, U+202E, U+FEFF…), разделители строки и абзаца
 * (U+2028, U+2029). Они прячут или переставляют видимые буквы, поэтому имя,
 * название или адрес читались бы не так, как записаны.
 */
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Переводы строки и табуляция — допустимы в многострочном тексте */
const LINE_BREAKS = /[\t\n\r]/g;

/** true — в строке есть невидимый или управляющий знак; multiline пропускает \t, \n, \r */
export function hasHiddenChars(text: string, options: { multiline?: boolean } = {}): boolean {
  const checked = options.multiline ? text.replace(LINE_BREAKS, '') : text;
  return HIDDEN_CHARS.test(checked);
}
