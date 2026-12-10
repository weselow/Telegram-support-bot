/**
 * Ожидание со сроком: по его истечении — отказ с понятной ошибкой, а не
 * зависание. Нужен там, где клиент Redis при обрыве связи копит команды и
 * повторяет их дольше, чем можно держать запрос пользователя.
 */
export async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${what} timed out after ${String(ms)} ms`));
    }, ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
