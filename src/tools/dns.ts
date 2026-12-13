import { z } from 'zod';
import { tool } from '../tool.ts';
import { summarize } from '../regru.ts';
import { dn, domainsList, domain } from './common.ts';

const sub = z.string().default('@').describe('Поддомен: @ — сам домен, * — все остальные, либо имя (www, mail)');
const doms = domainsList;

type Action = { action: string; [k: string]: unknown };

/** One record-adding call per tool; zone/update_records is exposed separately for batches. */
function addRecord(fn: string, name: string, title: string, description: string, fields: z.ZodRawShape, map: (a: Record<string, unknown>) => Record<string, unknown>) {
  return tool({
    name, title, kind: 'write', description: `${description} Работает, только если домен на ns1.reg.ru/ns2.reg.ru (иначе DOMAIN_IS_NOT_USE_REGRU_NSS). Запись применяется сразу, кеш DNS — по TTL.`,
    input: { domains: doms, subdomain: sub, ...fields },
    run: async (a: Record<string, unknown>, rc) => summarize(await rc.call(`zone/${fn}`, { domains: dn(a.domains as string[]), subdomain: a.subdomain, ...map(a) }, { write: true })),
  });
}

export const dnsTools = [
  tool({
    name: 'regru_dns_records', title: 'DNS-записи', kind: 'read',
    description: 'Все ресурсные записи зоны домена: subname, rectype, content, prio. Только для доменов на DNS Рег.ру.',
    input: { domains: doms },
    run: async (a, rc) => summarize(await rc.call('zone/get_resource_records', { domains: dn(a.domains) })),
  }),
  addRecord('add_alias', 'regru_dns_add_a', 'Добавить A-запись', 'Привязывает поддомен к IPv4-адресу (A).', { ipaddr: z.string().describe('IPv4') }, (a) => ({ ipaddr: a.ipaddr })),
  addRecord('add_aaaa', 'regru_dns_add_aaaa', 'Добавить AAAA-запись', 'Привязывает поддомен к IPv6-адресу (AAAA).', { ipaddr: z.string().describe('IPv6') }, (a) => ({ ipaddr: a.ipaddr })),
  addRecord('add_cname', 'regru_dns_add_cname', 'Добавить CNAME', 'Делает поддомен синонимом другого имени. CNAME нельзя совмещать с другими записями у того же поддомена (CONFLICT_CNAME).', { canonical_name: z.string() }, (a) => ({ canonical_name: a.canonical_name })),
  addRecord('add_mx', 'regru_dns_add_mx', 'Добавить MX', 'Почтовый сервер для домена. priority 0 — главный.', { mail_server: z.string().describe('Имя сервера (лучше имя, не IP)'), priority: z.number().int().min(0).optional() }, (a) => ({ mail_server: a.mail_server, priority: a.priority })),
  addRecord('add_txt', 'regru_dns_add_txt', 'Добавить TXT', 'TXT-запись (SPF, DKIM, подтверждение владения). Только ASCII-символы.', { text: z.string() }, (a) => ({ text: a.text })),
  addRecord('add_ns', 'regru_dns_add_ns', 'Добавить NS для поддомена', 'Передаёт управление поддоменом другим DNS-серверам.', { dns_server: z.string(), record_number: z.number().int().optional() }, (a) => ({ dns_server: a.dns_server, record_number: a.record_number })),
  addRecord('add_srv', 'regru_dns_add_srv', 'Добавить SRV', 'Сервисная запись. service в виде _sip._udp.', { service: z.string(), priority: z.number().int(), weight: z.number().int().optional(), target: z.string(), port: z.number().int() }, (a) => ({ service: a.service, priority: a.priority, weight: a.weight, target: a.target, port: a.port })),
  addRecord('add_caa', 'regru_dns_add_caa', 'Добавить CAA', 'Кто может выпускать SSL-сертификаты для поддомена.', { flags: z.union([z.literal(0), z.literal(128)]).default(0), tag: z.enum(['issue', 'issuewild', 'iodef']), value: z.string() }, (a) => ({ flags: a.flags, tag: a.tag, value: a.value })),
  addRecord('add_https', 'regru_dns_add_https', 'Добавить HTTPS-запись', 'HTTPS (SVCB) запись. priority 0 — AliasMode, больше 0 — ServiceMode.', { priority: z.number().int().min(0), target: z.string(), value: z.string().optional().describe('alpn=h2,h3 ipv4hint=... через пробел') }, (a) => ({ priority: a.priority, target: a.target, value: a.value })),
  tool({
    name: 'regru_dns_remove', title: 'Удалить DNS-запись', kind: 'destructive',
    description: 'Удаляет запись. Без content удалит ВСЕ записи этого типа у поддомена. Перед удалением смотри regru_dns_records, чтобы удалить именно нужную.',
    input: {
      domains: doms, subdomain: sub,
      record_type: z.enum(['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'SRV', 'CAA', 'HTTPS']),
      content: z.string().optional().describe('Значение записи; без него удаляются все записи типа'),
      priority: z.number().int().optional().describe('Для MX/SRV'),
    },
    run: async (a, rc) => summarize(await rc.call('zone/remove_record', { domains: dn(a.domains), subdomain: a.subdomain, record_type: a.record_type, content: a.content, priority: a.priority }, { write: true })),
  }),
  tool({
    name: 'regru_dns_batch', title: 'Пакет изменений DNS', kind: 'destructive',
    description: 'Несколько добавлений/удалений записей одним запросом, по порядку (при ошибке остальное не применяется). Элемент: {action: add_alias|add_aaaa|add_cname|add_mx|add_txt|add_ns|add_srv|add_caa|add_https|remove_record, subdomain, ...поля как у соответствующей функции: ipaddr, canonical_name, mail_server+priority, text, dns_server, service/target/port, flags/tag/value; для remove_record: record_type, content, priority}. Только партнёры. Один и тот же action_list применяется ко всем домены из списка.',
    input: { domains: doms, action_list: z.array(z.object({ action: z.string() }).catchall(z.union([z.string(), z.number()]))).min(1).max(50) },
    run: async (a, rc) => {
      const list = a.action_list as Action[];
      return summarize(await rc.call('zone/update_records', { domains: dn(a.domains), action_list: list }, { write: true }));
    },
  }),
  tool({
    name: 'regru_dns_soa', title: 'TTL зоны', kind: 'write',
    description: 'Меняет время жизни кеша зоны (ttl) и негативного кеша (minimum_ttl). Формат: секунды или число с суффиксом m/w/d/h (например 1d, 4h).',
    input: { domains: doms, ttl: z.string().optional(), minimum_ttl: z.string().optional() },
    run: async (a, rc) => summarize(await rc.call('zone/update_soa', { domains: dn(a.domains), ttl: a.ttl, minimum_ttl: a.minimum_ttl }, { write: true })),
  }),
  tool({
    name: 'regru_dns_clear', title: 'Очистить DNS-зону', kind: 'destructive',
    description: 'УДАЛЯЕТ ВСЕ записи зоны: сайт и почта перестанут работать. Делай только по прямой просьбе пользователя с названием домена, предварительно сохрани список из regru_dns_records.',
    input: { domains: doms },
    run: async (a, rc) => summarize(await rc.call('zone/clear', { domains: dn(a.domains) }, { write: true })),
  }),
  tool({
    name: 'regru_dnssec_status', title: 'Статус DNSSEC', kind: 'read',
    description: 'DNSSEC доменов: enabled, disabled или updating.',
    input: { domains: doms },
    run: async (a, rc) => summarize(await rc.call('dnssec/get_status', { domains: dn(a.domains) })),
  }),
  tool({
    name: 'regru_dnssec_records', title: 'Записи DNSSEC', kind: 'read',
    description: 'DS и DNSKEY записи домена (для домена на DNS Рег.ру), либо записи как они лежат в родительской зоне.',
    input: { domains: doms },
    run: async (a, rc) => summarize(await rc.call('dnssec/get_records', { domains: dn(a.domains) })),
  }),
  tool({
    name: 'regru_dnssec_set', title: 'Включить/выключить DNSSEC', kind: 'write',
    description: 'Включает или выключает DNSSEC. Включение работает только для доменов на DNS Рег.ру. Процесс асинхронный: проверяй regru_dnssec_status. Если выключаешь у домена с DS в родительской зоне, сначала убедись, что DS убран, иначе домен перестанет резолвиться у валидирующих резолверов.',
    input: { domains: doms, enabled: z.boolean() },
    run: async (a, rc) => summarize(await rc.call(a.enabled ? 'dnssec/enable' : 'dnssec/disable', { domains: dn(a.domains) }, { write: true })),
  }),
  tool({
    name: 'regru_dnssec_rollover', title: 'Обновить ключ DNSSEC', kind: 'write',
    description: 'Смена ключа DNSSEC для домена на DNS Рег.ру: ksk (с обновлением DS у реестра) или zsk. Асинхронно, проверяй regru_dnssec_status.',
    input: { domains: doms, key: z.enum(['ksk', 'zsk']) },
    run: async (a, rc) => summarize(await rc.call(a.key === 'ksk' ? 'dnssec/renew_ksk' : 'dnssec/renew_zsk', { domains: dn(a.domains) }, { write: true })),
  }),
  tool({
    name: 'regru_dnssec_add_keys', title: 'Передать DS в реестр', kind: 'write',
    description: 'Передаёт в родительскую зону DS/DNSKEY для домена НЕ на DNS Рег.ру (ключи у стороннего DNS). Без records Рег.ру попробует взять ключи с авторитетного DNS.',
    input: { domain, records: z.array(z.string()).optional().describe('Строки вида «example.ru. 3600 IN DS 2371 13 2 <digest>» или DNSKEY') },
    run: async (a, rc) => summarize(await rc.call('dnssec/add_keys', { domains: [{ dname: dn([a.domain])[0].dname, records: a.records }] }, { write: true })),
  }),
];
