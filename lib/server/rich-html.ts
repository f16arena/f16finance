import sanitizeHtml from 'sanitize-html'

/**
 * Очистка форматированного текста регламентов.
 *
 * Описания и статьи показываются как HTML на сайте и в кассе. Без очистки
 * сотрудник мог сохранить в описании скрипт, и он выполнялся бы от имени
 * владельца, открывшего страницу. Разрешаем ровно то, что умеет наш редактор.
 */
const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 's', 'strike',
    'a', 'blockquote', 'code', 'pre', 'mark', 'span', 'div', 'img',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col', 'caption',
  ],
  allowedAttributes: {
    a: ['href', 'target', 'rel', 'class'],
    img: ['src', 'alt', 'title', 'width', 'height'],
    ol: ['start', 'type'],
    th: ['colspan', 'rowspan', 'colwidth'],
    td: ['colspan', 'rowspan', 'colwidth'],
    mark: ['data-color'],
    '*': ['style'],
  },
  allowedStyles: {
    '*': {
      color: [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i, /^inherit$/],
      'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i],
      'text-align': [/^(left|right|center|justify)$/],
      width: [/^\d+(\.\d+)?(px|%)$/],
      'min-width': [/^\d+(\.\d+)?(px|%)$/],
    },
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['http', 'https', 'data'] },
  allowProtocolRelative: false,
}

/** Обычный текст без тегов возвращаем как есть: «температура < 5 & сухо» не портим. */
export function cleanRichHtml<T extends string | null | undefined>(value: T): T {
  if (typeof value !== 'string' || !/<[a-z!/?]/i.test(value)) return value
  return sanitizeHtml(value, OPTIONS) as T
}

export function cleanRows<R extends Record<string, any>>(rows: R[] | null | undefined, ...fields: string[]): R[] {
  return (rows || []).map((row) => {
    const next: Record<string, any> = { ...row }
    for (const field of fields) if (field in next) next[field] = cleanRichHtml(next[field])
    return next as R
  })
}
