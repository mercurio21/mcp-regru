// REG.API 2 client (https://www.reg.ru/reseller/api2doc). Auth: login + password (or the separate API password).
// Error texts are written for the agent: it never sees HTTP headers, so every hint goes into the text.

export const REGRU_BASE = 'https://api.reg.ru/api/regru2';
const TIMEOUT_MS = 25_000;

export class RegruError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 0, code = '') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type Creds = { username: string; password: string };

type Json = Record<string, unknown>;

/** Advice per REG.API error code: whether a retry helps and what to do instead. */
const ADVICE: Record<string, string> = {
  PASSWORD_AUTH_FAILED: 'Логин или пароль неверны. Повтор не поможет: пользователь должен пересохранить ключи в роутере (можно использовать отдельный пароль для API из «Настроек API»).',
  USER_AUTHENTICATION_FAILED: 'Логин или пароль неверны. Повтор не поможет: пользователь должен пересохранить ключи в роутере.',
  NO_USERNAME: 'Не передан логин. Пользователь должен сохранить ключи в роутере.',
  NO_AUTH: 'Не передан пароль. Пользователь должен сохранить ключи в роутере.',
  ACCESS_DENIED_FROM_IP: 'Рег.ру не пускает в API с IP этого сервера. Повтор не поможет: пользователю нужно добавить адрес в «Настройки API → разрешённые IP» (адрес исходящих запросов сервера смотри в README репозитория mcp-regru).',
  ACCESS_DENIED: 'Доступ аккаунта к API заблокирован Рег.ру. Повтор не поможет: нужно писать в поддержку.',
  ACCOUNT_BLOCKED: 'Аккаунт заблокирован Рег.ру. Повтор не поможет: пользователь должен разблокировать его в личном кабинете.',
  PURCHASES_DISABLED: 'Для этого аккаунта запрещены покупки через API. Повтор не поможет.',
  RESELLER_AUTH_FAILED: 'Функция доступна только партнёрам Рег.ру. Повтор не поможет: у аккаунта нет партнёрского статуса.',
  NOT_ENOUGH_MONEY: 'Не хватает денег на счёте Рег.ру. Операция НЕ выполнена. Нужно пополнить баланс (regru_balance покажет остаток) и повторить; либо передай ok_if_no_money=1, чтобы создать неоплаченный счёт.',
  BILLING_LOCK: 'У аккаунта уже идёт другая операция с деньгами. Операция НЕ выполнена. Повтори через 10–30 секунд, не запуская платные операции параллельно.',
  SERVICE_UNAVAILABLE: 'REG.API временно недоступен. Для чтения повтори через минуту; для записи сначала перечитай состояние: операция могла пройти.',
  DOMAIN_NOT_FOUND: 'Домен не найден на аккаунте (или принадлежит другому). Проверь написание через regru_domains_list.',
  DOMAIN_PROTECTION: 'У домена включена защита: операции через API запрещены. Снять защиту может только владелец в личном кабинете.',
  DOMAIN_ALREADY_EXISTS: 'Домен уже зарегистрирован кем-то. Выбери другое имя (regru_domain_suggest подскажет варианты).',
  DOMAIN_ORDER_LOCKED: 'По этому домену ещё не закончена другая операция. Повтори позже.',
  DOMAIN_IS_NOT_USE_REGRU_NSS: 'Домен делегирован не на ns1.reg.ru/ns2.reg.ru, поэтому DNS-зону на Рег.ру редактировать нельзя. Либо правь записи у DNS-провайдера, либо сначала верни NS Рег.ру через regru_domain_nss_set.',
  DOMAIN_IS_NOT_ACTIVE: 'Домен ещё не активирован (не оплачен или не зарегистрирован). Дождись активации.',
  ESIA_IDENTIFICATION_REQUIRED: 'Для операций с .ru/.su/.рф нужна идентификация владельца аккаунта через Госуслуги (ФЗ-569). Повтор не поможет: пользователь проходит идентификацию в личном кабинете Рег.ру.',
  DOMAIN_CLIENT_TRANSFER_PROHIBITED: 'Домен закрыт от переноса у прежнего регистратора. Пусть пользователь снимет блокировку (clientTransferProhibited) там.',
  DOMAIN_TOO_YOUNG: 'С момента регистрации домена прошло меньше 60 дней, перенос пока невозможен.',
  NOT_ALLOWED_ORDER_BY_API: 'Услугу нельзя заказать через API, только в личном кабинете.',
  PARAMETER_MISSING: 'Не хватает обязательного параметра (его имя в тексте ошибки). Повтор с теми же данными не поможет.',
  PARAMETER_INCORRECT: 'Параметр в неверном формате (его имя в тексте ошибки). Повтор с теми же данными не поможет.',
  NO_SUCH_COMMAND: 'Такой функции нет в REG.API.',
  INVALID_DOMAIN_NAME_FORMAT: 'Неверное имя домена или зона не обслуживается Рег.ру.',
  DOMAIN_BAD_NAME: 'Имя зарезервировано реестром или это премиум-домен: для премиума нужен reg_premium=1 (цену смотри в regru_domain_check/regru_premium_prices).',
};

function advice(code: string, text: string): string {
  const a = ADVICE[code];
  return a ? `${a} [${code}: ${text}]` : `${code}${text ? `: ${text}` : ''}. Повтор с теми же данными вряд ли поможет; если код не говорит сам за себя, сверься с REG.API.`;
}

export class RegruClient {
  #creds: Creds;
  #fetch: typeof fetch;
  #base: string;

  constructor(creds: Creds, fetchImpl: typeof fetch = fetch, base = REGRU_BASE) {
    this.#creds = creds;
    this.#fetch = fetchImpl;
    this.#base = base;
  }

  /**
   * Calls `<category>/<func>`. `params` go into `input_data` (JSON), so arrays and nested hashes work.
   * `write` makes timeouts say that the operation may have been applied.
   * Returns `answer` of a successful response; top-level errors throw RegruError.
   */
  async call(path: string, params: Json = {}, opts: { write?: boolean } = {}): Promise<Json> {
    const form = new URLSearchParams();
    form.set('username', this.#creds.username);
    form.set('password', this.#creds.password);
    form.set('input_format', 'json');
    form.set('output_format', 'json');
    form.set('output_content_type', 'plain');
    form.set('input_data', JSON.stringify(clean(params)));

    let res: Response;
    try {
      res = await this.#fetch(`${this.#base}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new RegruError(opts.write
        ? `Рег.ру не ответил на ${path} (${why}). Операция МОГЛА выполниться: сначала перечитай состояние (regru_domains_list / regru_domain_info), потом решай, повторять ли.`
        : `Рег.ру не ответил на ${path} (${why}). Чтение безопасно повторить через минуту.`);
    }
    const raw = await res.text();
    let body: Json;
    try {
      body = JSON.parse(raw) as Json;
    } catch {
      const snippet = raw.slice(0, 300).replace(/\s+/g, ' ');
      if (res.status >= 500) {
        throw new RegruError(opts.write
          ? `Рег.ру ответил ${res.status} на ${path}. Операция МОГЛА выполниться: перечитай состояние перед повтором. Ответ: ${snippet}`
          : `Рег.ру ответил ${res.status} на ${path}. Повтори чтение через минуту. Ответ: ${snippet}`, res.status);
      }
      throw new RegruError(`Рег.ру вернул не JSON (HTTP ${res.status}) на ${path}: ${snippet}`, res.status);
    }
    if (body.result === 'error') {
      const code = String(body.error_code ?? '');
      const text = String(body.error_text ?? '');
      const params2 = body.error_params && typeof body.error_params === 'object' ? ` ${JSON.stringify(body.error_params)}` : '';
      throw new RegruError(`${path}: ${advice(code, text)}${params2}`, res.status, code);
    }
    return (body.answer as Json | undefined) ?? {};
  }
}

/** Drop undefined/null/empty-string values so optional fields are not sent at all. */
export function clean(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') {
    const out: Json = {};
    for (const [k, x] of Object.entries(v as Json)) {
      if (x === undefined || x === null || x === '') continue;
      out[k] = clean(x);
    }
    return out;
  }
  return v;
}

/** Per-domain results: attach a plain-language summary, and translate the per-domain error codes. */
export function summarize(answer: Json, key = 'domains'): Json {
  const list = answer[key];
  if (!Array.isArray(list)) return answer;
  let ok = 0;
  const items = list.map((d) => {
    const item = { ...(d as Json) };
    const failed = item.result === 'error' || item.error_code !== undefined || item.error_text !== undefined;
    if (failed) {
      const code = String(item.error_code ?? '');
      const text = String(item.error_text ?? item.result ?? '');
      item.hint = advice(code, text);
    } else {
      ok++;
    }
    return item;
  });
  return { ...answer, [key]: items, summary: `${ok} из ${items.length} успешно${ok < items.length ? '; у неудачных смотри hint' : ''}` };
}
