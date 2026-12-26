/**
 * Чаты, куда бот сам ничего не пишет: TELEGRAM_MUTED_CHAT_IDS, номера через запятую.
 *
 * Глушим по получателю, а не стиранием organizations.telegram_owner_chat_id: без него
 * часть кронов уходит в общий TELEGRAM_CHAT_ID с данными всех организаций.
 * Мимо запрета (evenIfMuted в lib/telegram/send.ts) идут ответы на команды, отправка
 * по кнопке с сайта и то, что владелец оставил 26.12.2026: праздники, дни рождения
 * и просроченные долги поставщикам.
 */
export function isTelegramChatMuted(
  chatId: string | number | null | undefined,
  list: string | undefined = process.env.TELEGRAM_MUTED_CHAT_IDS,
): boolean {
  const id = String(chatId ?? '').trim()
  if (!id) return false
  return String(list || '')
    .replace(/["']/g, '')
    .split(/[\s,;]+/)
    .includes(id)
}
