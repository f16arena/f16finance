// Флаги запуска Chromium для PDF. Набор @sparticuz/chromium (--single-process, --no-zygote и т.п.)
// рассчитан на его урезанную сборку под Vercel — системный Chromium с ним падает на старте.
// На своём сервере (CHROMIUM_PATH) — обычный headless в контейнере: без песочницы
// (контейнер и так изолирован) и без /dev/shm (в Docker он всего 64 МБ).
const SYSTEM_CHROMIUM_ARGS = ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']

export function pdfChromiumArgs(sparticuzArgs: string[]): string[] {
  return process.env.CHROMIUM_PATH ? SYSTEM_CHROMIUM_ARGS : sparticuzArgs
}

// Шаблонам отчётов нужны только шрифты Google и встроенные картинки.
const PDF_ALLOWED_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com'])

export function isPdfRequestAllowed(url: string): boolean {
  if (/^(data|about|blob):/i.test(url)) return true
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && PDF_ALLOWED_HOSTS.has(parsed.hostname)
  } catch {
    return false
  }
}

/**
 * Страница собирается из данных, присланных браузером, а Chromium стоит внутри
 * сервера и видит его внутреннюю сеть. Скрипты выключаем, лишние адреса не пускаем.
 */
export async function lockDownPdfPage(page: import('puppeteer-core').Page): Promise<void> {
  await page.setJavaScriptEnabled(false)
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    void (isPdfRequestAllowed(request.url()) ? request.continue() : request.abort()).catch(() => undefined)
  })
}
