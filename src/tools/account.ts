import { z } from 'zod';
import { tool } from '../tool.ts';
import { summarize } from '../regru.ts';
import { dn, domainsList, domain, one } from './common.ts';

type Row = Record<string, unknown>;

export const accountTools = [
  tool({
    name: 'regru_whoami', title: 'Проверка доступа', kind: 'read',
    description: 'Проверяет логин, пароль и IP сервера (REG.API nop). Первая проверка, если что-то не работает: ошибка ACCESS_DENIED_FROM_IP значит, что IP не добавлен в «Настройки API».',
    input: {},
    run: (_a, rc) => rc.call('nop'),
  }),
  tool({
    name: 'regru_balance', title: 'Баланс', kind: 'read',
    description: 'Баланс счёта в Рег.ру: prepay (деньги), blocked (заморожено), credit (кредит партнёра).',
    input: { currency: z.enum(['RUR', 'USD', 'EUR', 'UAH']).optional().describe('По умолчанию RUR') },
    run: (a, rc) => rc.call('user/get_balance', { currency: a.currency }),
  }),
  tool({
    name: 'regru_domain_check', title: 'Проверка доступности домена', kind: 'read',
    description: 'Свободен ли домен для регистрации (result=Available) или для переноса (is_transfer=true). Для премиум-доменов возвращает цену. Недоступно обычным клиентам без партнёрского статуса: тогда будет RESELLER_AUTH_FAILED, а ответить можно через regru_domain_nop_check.',
    input: {
      domains: domainsList,
      is_transfer: z.boolean().optional().describe('Проверять возможность переноса в Рег.ру вместо регистрации'),
      premium_as_taken: z.boolean().optional().describe('Считать премиум-домены занятыми'),
      currency: z.enum(['RUR', 'USD', 'EUR', 'UAH']).optional(),
    },
    run: async (a, rc) => summarize(await rc.call('domain/check', {
      domains: dn(a.domains), is_transfer: a.is_transfer ? 1 : undefined, premium_as_taken: a.premium_as_taken ? 1 : undefined, currency: a.currency,
    })),
  }),
  tool({
    name: 'regru_domain_nop_check', title: 'Есть ли домен на аккаунте', kind: 'read',
    description: 'Проверяет, лежит ли домен на этом аккаунте, и отдаёт его service_id (domain/nop). Не говорит, свободен ли чужой домен: для этого regru_domain_check.',
    input: { domain },
    run: (a, rc) => rc.call('domain/nop', { dname: one(a.domain) }),
  }),
  tool({
    name: 'regru_domain_suggest', title: 'Подбор имён', kind: 'read',
    description: 'Подбирает свободные имена по ключевому слову (как сервис Reg.Choice) и показывает, в каких зонах имя доступно. Только для партнёрских аккаунтов.',
    input: {
      word: z.string().describe('Главное слово, например «дом» или «coffee»'),
      additional_word: z.string().optional(),
      category: z.enum(['pattern', 'search_trends', 'all']).optional(),
      tlds: z.array(z.string()).optional().describe('Зоны: com, net, org, ru, su, рф, ...'),
      use_hyphen: z.boolean().optional(),
    },
    run: (a, rc) => rc.call('domain/get_suggest', { word: a.word, additional_word: a.additional_word, category: a.category, tlds: a.tlds, use_hyphen: a.use_hyphen ? 1 : undefined }),
  }),
  tool({
    name: 'regru_prices', title: 'Цены на домены', kind: 'read',
    description: 'Цены регистрации и продления по зонам за год (reg_price, renew_price, reg_min_period/reg_max_period). Весь прайс огромен, поэтому указывай зоны в tlds. Цены с вашим тарифом, если аккаунт партнёрский.',
    input: {
      tlds: z.array(z.string()).optional().describe('Зоны без точки: ru, com, рф. Без списка вернётся только число зон и первые 30'),
      currency: z.enum(['RUR', 'USD', 'EUR', 'UAH']).optional(),
    },
    run: async (a, rc) => {
      const ans = await rc.call('domain/get_prices', { show_renew_data: 1, currency: a.currency });
      const prices = (ans.prices ?? {}) as Record<string, Row>;
      const names = Object.keys(prices);
      const want = a.tlds?.map((t) => t.toLowerCase().replace(/^\./, ''));
      const picked = want ? want.flatMap((t) => [t, `__idn.${t}`]).filter((t) => t in prices) : names.slice(0, 30);
      return {
        currency: ans.currency, price_group: ans.price_group, zones_total: names.length,
        not_found: want?.filter((t) => !(t in prices)),
        prices: Object.fromEntries(picked.map((t) => [t, prices[t]])),
        note: '__idn.<зона> — цена для кириллических имён, если отличается',
      };
    },
  }),
  tool({
    name: 'regru_premium_prices', title: 'Цены премиум-доменов', kind: 'read',
    description: 'Цены регистрации/продления премиум-доменов (до 100). Только для партнёров.',
    input: { domains: z.array(z.string()).min(1).max(100), currency: z.enum(['RUR', 'USD', 'EUR', 'UAH']).optional() },
    run: (a, rc) => rc.call('domain/get_premium_prices', { domains: a.domains, currency: a.currency }),
  }),
  tool({
    name: 'regru_tld_info', title: 'Правила зоны', kind: 'read',
    description: 'Правила доменной зоны: допустимая длина имени, IDN, число NS, периоды регистрации и продления, окна продления и восстановления, нужна ли проверка email.',
    input: { tld: z.string().describe('Зона без точки: ru, com, рф') },
    run: (a, rc) => rc.call('domain/get_tld_info', { tld: a.tld.replace(/^\./, '').toLowerCase() }),
  }),
  tool({
    name: 'regru_deleted_domains', title: 'Освобождающиеся домены', kind: 'read',
    description: 'Список освобождённых доменов в .ru/.рф/.su по датам удаления (как страница «Свободные и удалённые домены»). Только для партнёров.',
    input: {
      tlds: z.array(z.string()).optional(), deleted_from: z.string().optional().describe('ГГГГ-ММ-ДД'), deleted_to: z.string().optional(),
      only_free: z.boolean().optional().describe('Только свободные сегодня'),
    },
    run: (a, rc) => rc.call('domain/get_deleted', { tlds: a.tlds, deleted_from: a.deleted_from, deleted_to: a.deleted_to, hidereg: a.only_free ? 1 : undefined }),
  }),
];
