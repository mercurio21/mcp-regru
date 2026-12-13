import { z } from 'zod';
import { tool } from '../tool.ts';
import { RegruError, summarize } from '../regru.ts';
import { dn, domain, domainsList, one, payment } from './common.ts';

const contacts = z.record(z.string(), z.union([z.string(), z.number()])).describe(
  'Контакты владельца плоским объектом, поля зависят от зоны. .ru/.su/.рф физлицо: person_r_surname, person_r_name, person_r_patronimic, person_surname, person_name, person_patronimic (латиницей), birth_date (ДД.ММ.ГГГГ), passport_series, passport_number_short, passport_place, passport_date, p_addr_zip, p_addr_city, p_addr_street, p_addr_house, p_addr_flat, phone (+7 495 1234567), e_mail, country (RU), code (ИНН, если есть), is_entrepreneur. Организация: org, org_r, code (ИНН), kpp, address_r_zip/city/street/house, p_addr_*, phone, e_mail, country. .com/.net/.org/.biz/.info: o_/a_/t_/b_ + first_name, last_name, email, phone, addr, city, state, postcode, country_code, company. Полный список полей по зонам: домен-регистрация в документации REG.API (domain/create).');

const nss = z.array(z.object({ ns: z.string(), ips: z.array(z.string()).optional().describe('IP — только если NS внутри регистрируемого домена (glue)') })).min(2).max(4)
  .describe('DNS-серверы в порядке приоритета (минимум 2). Бесплатный DNS Рег.ру: ns1.reg.ru и ns2.reg.ru');

function nssHash(list: Array<{ ns: string; ips?: string[] }>): Record<string, unknown> {
  const h: Record<string, unknown> = {};
  list.forEach((x, i) => {
    h[`ns${i}`] = x.ns.trim().toLowerCase();
    if (x.ips?.length) h[`ns${i}ip`] = x.ips.join(',');
  });
  return h;
}

export const domainTools = [
  tool({
    name: 'regru_domains_list', title: 'Мои домены', kind: 'read',
    description: 'Домены аккаунта: имя, service_id, state (A активен, N не оплачен/не зарегистрирован, S приостановлен), дата создания и окончания. Фильтры нужны для больших аккаунтов.',
    input: {
      name_contains: z.string().optional().describe('Подстрока в имени'),
      expires_before: z.string().optional().describe('ГГГГ-ММ-ДД: только домены, истекающие до этой даты'),
      state: z.enum(['A', 'N', 'S']).optional(),
    },
    run: async (a, rc) => {
      const ans = await rc.call('service/get_list', { servtype: 'domain' });
      let list = (ans.services ?? []) as Array<Record<string, string>>;
      const total = list.length;
      if (a.name_contains) list = list.filter((s) => s.dname?.includes(a.name_contains!.toLowerCase()));
      if (a.expires_before) list = list.filter((s) => s.expiration_date && s.expiration_date <= a.expires_before!);
      if (a.state) list = list.filter((s) => s.state === a.state);
      list.sort((x, y) => String(x.expiration_date).localeCompare(String(y.expiration_date)));
      return { total_on_account: total, shown: list.length, services: list.slice(0, 300), truncated: list.length > 300 };
    },
  }),
  tool({
    name: 'regru_domain_info', title: 'Сведения о доменах', kind: 'read',
    description: 'Статус и даты (service/get_info): state, creation_date, expiration_date. С with_contacts=true добавляет контакты владельца, с with_nss=true — DNS-серверы.',
    input: { domains: domainsList, with_contacts: z.boolean().optional(), with_nss: z.boolean().optional() },
    run: async (a, rc) => {
      const d = dn(a.domains);
      const info = summarize(await rc.call('service/get_info', { services: d.map((x) => ({ domain_name: x.dname })) }), 'services');
      const out: Record<string, unknown> = { info };
      if (a.with_contacts) out.contacts = summarize(await rc.call('service/get_details', { domains: d, show_contacts_only: 1, servtype: 'domain' }), 'services');
      if (a.with_nss) out.nss = summarize(await rc.call('domain/get_nss', { domains: d }));
      return out;
    },
  }),
  tool({
    name: 'regru_domain_register', title: 'Регистрация домена', kind: 'write',
    description: 'ПЛАТНО: заказывает регистрацию домена и списывает деньги с баланса (prepay). Выполняй только по явной просьбе пользователя, назвав домен, срок и цену (regru_prices). Контакты: либо profile_type+profile_name (профиль, созданный в личном кабинете: RU.PP, RU.ORG, GTLD, EU, TJ, NEWTCI.PP/ORG), либо contacts. Для .ru/.su/.рф нужны полные паспортные данные владельца (физлицо) или реквизиты (организация). Результат: bill_id, payment, по доменам result=success и service_id. Операцию нельзя отменить через API. Не хватает денег — NOT_ENOUGH_MONEY.',
    input: {
      domain, period: z.number().int().min(1).max(10).describe('Лет. Для .ru/.su/.рф только 1'),
      profile_type: z.string().optional(), profile_name: z.string().optional(), contacts: contacts.optional(),
      nss: nss.optional().describe('Без NS ставятся ns1.reg.ru/ns2.reg.ru (бесплатный DNS Рег.ру)'),
      not_delegated: z.boolean().optional().describe('.ru/.su/.рф: зарегистрировать неделегированным'),
      private_person: z.boolean().optional().describe('Скрыть контакты в whois (где зона позволяет)'),
      enduser_ip: z.string().optional().describe('IP заказчика; обязателен у партнёров'),
      comment: z.string().max(255).optional(),
      ...payment,
    },
    run: async (a, rc) => {
      if (!a.contacts && !(a.profile_type && a.profile_name)) {
        throw new RegruError('Нужны контакты владельца: либо profile_type+profile_name (профиль из личного кабинета), либо contacts. Регистрация НЕ выполнялась.');
      }
      const body: Record<string, unknown> = {
        domain_name: one(a.domain), period: a.period, enduser_ip: a.enduser_ip, comment: a.comment,
        not_delegated: a.not_delegated ? 1 : undefined, ok_if_no_money: a.ok_if_no_money ? 1 : undefined,
        nss: a.nss ? nssHash(a.nss) : { ns0: 'ns1.reg.ru', ns1: 'ns2.reg.ru' },
      };
      if (a.profile_type && a.profile_name) { body.profile_type = a.profile_type; body.profile_name = a.profile_name; } else body.contacts = a.contacts;
      if (a.private_person) body.private_person_flag = 1;
      return summarize(await rc.call('domain/create', body, { write: true }));
    },
  }),
  tool({
    name: 'regru_domain_renew', title: 'Продление', kind: 'write',
    description: 'ПЛАТНО: продлевает домены на period лет, списывает деньги. Только по явной просьбе, назвав домены и срок. Допустимые периоды и окна продления смотри в regru_tld_info. Ответ: status renew_success или only_bill_created (создан счёт, денег не хватило).',
    input: { domains: domainsList, period: z.number().int().min(1).max(10), ...payment },
    run: async (a, rc) => summarize(await rc.call('service/renew', { domains: dn(a.domains), period: a.period, ok_if_no_money: a.ok_if_no_money ? 1 : undefined }, { write: true }), 'services'),
  }),
  tool({
    name: 'regru_autorenew_set', title: 'Автопродление', kind: 'write',
    description: 'Включает или выключает автопродление домена. Включённое автопродление будет списывать деньги само.',
    input: { domain, enabled: z.boolean() },
    run: (a, rc) => rc.call('service/set_autorenew_flag', { dname: one(a.domain), flag_value: a.enabled ? 1 : 0 }, { write: true }),
  }),
  tool({
    name: 'regru_contacts_update', title: 'Сменить контакты домена', kind: 'write',
    description: 'Меняет контактные данные владельца у доменов одной зоны/типа (все .ru физлица, или все .ru организации, или все gTLD вместе). Для .ru/.рф смена владельца может требовать документов: ответ покажет. В зоне .md смена платная (payout_agreement). Поля — как в regru_domain_register.',
    input: { domains: domainsList, contacts, payout_agreement: z.boolean().optional().describe('Согласие на платную смену (.md, .eu)') },
    run: async (a, rc) => summarize(await rc.call('domain/update_contacts', { domains: dn(a.domains), contacts: a.contacts, payout_agreement: a.payout_agreement ? 1 : undefined }, { write: true })),
  }),
  tool({
    name: 'regru_privacy_set', title: 'Скрытие контактов в whois', kind: 'write',
    description: 'Включает/выключает Private Person: скрытие персональных данных владельца в whois.',
    input: { domains: domainsList, hidden: z.boolean() },
    run: async (a, rc) => summarize(await rc.call('domain/update_private_person_flag', { domains: dn(a.domains), private_person_flag: a.hidden ? 1 : 0 }, { write: true })),
  }),
  tool({
    name: 'regru_nss_get', title: 'DNS-серверы домена', kind: 'read',
    description: 'NS-серверы доменов (и их IP, если сервер внутри домена). ns1.reg.ru/ns2.reg.ru значит, что DNS-зону можно править через regru_dns_*.',
    input: { domains: domainsList },
    run: async (a, rc) => summarize(await rc.call('domain/get_nss', { domains: dn(a.domains) })),
  }),
  tool({
    name: 'regru_nss_set', title: 'Сменить DNS-серверы', kind: 'write',
    description: 'Меняет NS-серверы доменов. Домен перестанет работать, если новые серверы не знают зону: сначала убедись, что зона там создана. Вернуть DNS Рег.ру: ns1.reg.ru и ns2.reg.ru (зона на них создаётся сама, но записи потом добавляй сам). Применяется в реестре с задержкой до нескольких часов.',
    input: { domains: domainsList, nss, payout_agreement: z.boolean().optional().describe('Согласие на платную смену (.md)') },
    run: async (a, rc) => summarize(await rc.call('domain/update_nss', { domains: dn(a.domains), nss: nssHash(a.nss), payout_agreement: a.payout_agreement ? 1 : undefined }, { write: true })),
  }),
  tool({
    name: 'regru_glue_ns', title: 'Дочерний NS (glue)', kind: 'write',
    description: 'Создаёт или удаляет собственный NS-сервер вида ns1.example.com с IP в реестре (только международные зоны: .com, .net, .org...). Нужен, когда NS находится внутри своего домена.',
    input: { domain, action: z.enum(['add', 'delete']), ns: z.string().describe('Имя NS, например ns1.example.com'), ip: z.string() },
    run: (a, rc) => rc.call(a.action === 'add' ? 'domain/register_ns' : 'domain/delete_ns', { domain_name: one(a.domain), ns0: a.ns, ns0ip: a.ip }, { write: true }),
  }),
  tool({
    name: 'regru_delegation_set', title: 'Делегирование', kind: 'write',
    description: 'delegated=true включает делегирование домена (домен начинает работать в DNS), false снимает его (домен перестаёт открываться; снятие доступно только партнёрам). Для .ru/.su/.рф нужна идентификация через Госуслуги.',
    input: { domains: domainsList, delegated: z.boolean() },
    run: async (a, rc) => summarize(await rc.call(a.delegated ? 'domain/delegate' : 'domain/undelegate', { domains: dn(a.domains) }, { write: true }), a.delegated ? 'domains' : 'domains'),
  }),
  tool({
    name: 'regru_email_verification', title: 'Подтверждение email (gTLD)', kind: 'write',
    description: 'Для международных зон нужно подтвердить email владельца, иначе домен приостановят. check_only=true только проверяет статус (ALREADY_VERIFIED, NOT_VERIFIED, SENT, NOT_REQUIRED), иначе ещё и отправляет письмо. Только партнёры.',
    input: { domain, check_only: z.boolean().optional() },
    run: (a, rc) => rc.call('domain/send_email_verification_letter', { dname: one(a.domain), check_only: a.check_only ? 1 : undefined }, { write: true }),
  }),
  tool({
    name: 'regru_docs_upload_link', title: 'Ссылка для загрузки документов', kind: 'write',
    description: 'Ссылка, по которой владелец .ru/.su/.рф домена загружает документы (паспорт, реквизиты) для подтверждения данных. Отдай ссылку пользователю.',
    input: { domain },
    run: (a, rc) => rc.call('domain/get_docs_upload_uri', { dname: one(a.domain) }),
  }),
  tool({
    name: 'regru_transfer_in', title: 'Перенос домена в Рег.ру', kind: 'write',
    description: 'ПЛАТНО: заявка на перенос домена от другого регистратора в Рег.ру (списывает деньги, продлевает домен на год). Нужен authinfo (EPP-код) от прежнего регистратора и снятая там блокировка переноса. Для .ru/.su/.рф контакты и NS подтягиваются сами, но нужно подтверждение у прежнего регистратора. Статус: regru_transfer_status. Проверить возможность: regru_domain_check с is_transfer=true.',
    input: {
      domain, authinfo: z.string().min(5).max(48).describe('Код переноса (EPP)'), period: z.number().int().min(1).max(10).optional(),
      profile_type: z.string().optional(), profile_name: z.string().optional(), contacts: contacts.optional(), nss: nss.optional(), ...payment,
    },
    run: async (a, rc) => {
      const body: Record<string, unknown> = { domain_name: one(a.domain), authinfo: a.authinfo, period: a.period, ok_if_no_money: a.ok_if_no_money ? 1 : undefined, nss: a.nss ? nssHash(a.nss) : undefined };
      if (a.profile_type && a.profile_name) { body.profile_type = a.profile_type; body.profile_name = a.profile_name; } else body.contacts = a.contacts ?? {};
      return summarize(await rc.call('domain/transfer', body, { write: true }));
    },
  }),
  tool({
    name: 'regru_transfer_status', title: 'Статус переноса', kind: 'read',
    description: 'Статус переноса в Рег.ру: pendingPayment (ждёт оплаты), pendingConfirmation (нужно подтверждение), authinfoError (неверный код, исправь regru_transfer_authinfo_fix), pendingTransfer и другие. Работает для зон, где Рег.ру регистратор; для остальных смотри whois.',
    input: { domains: domainsList },
    run: async (a, rc) => summarize(await rc.call('domain/get_transfer_status', { domains: dn(a.domains) })),
  }),
  tool({
    name: 'regru_transfer_authinfo_fix', title: 'Исправить код переноса', kind: 'write',
    description: 'Заменяет неверный authinfo у заявки на перенос. Работает только пока запрос не ушёл в реестр.',
    input: { domain, authinfo: z.string().min(5).max(32) },
    run: (a, rc) => rc.call('domain/set_new_authinfo', { dname: one(a.domain), authinfo: a.authinfo }, { write: true }),
  }),
  tool({
    name: 'regru_transfer_to_account', title: 'Передать домен на другой аккаунт', kind: 'destructive',
    description: 'Передаёт домены другому аккаунту Рег.ру (по логину). Домен уходит от вас: вернуть можно только с согласия получателя. Только партнёры и только владелец домена. Делай только по прямой просьбе пользователя с названием домена и получателя.',
    input: { domains: domainsList, new_user_name: z.string().describe('Логин получателя в Рег.ру') },
    run: async (a, rc) => summarize(await rc.call('domain/transfer_to_another_account', { domains: dn(a.domains), new_user_name: a.new_user_name }, { write: true })),
  }),
  tool({
    name: 'regru_incoming_transfers', title: 'Домены, передаваемые на аккаунт', kind: 'read',
    description: 'Входящие передачи доменов с других аккаунтов Рег.ру (id сообщения и домены). Принять или отклонить: regru_incoming_transfer_answer.',
    input: {},
    run: (_a, rc) => rc.call('domain/look_at_entering_list'),
  }),
  tool({
    name: 'regru_incoming_transfer_answer', title: 'Принять/отклонить входящую передачу', kind: 'write',
    description: 'Принимает (accept) или отклоняет (refuse) входящую передачу домена по id из regru_incoming_transfers. Принятый домен окажется на вашем балансе обязательств (продление за ваш счёт).',
    input: { id: z.string(), action: z.enum(['accept', 'refuse']) },
    run: (a, rc) => rc.call('domain/accept_or_refuse_entering_list', { id: a.id, action_type: a.action }, { write: true }),
  }),
  tool({
    name: 'regru_request_transfer', title: 'Запросить домен с другого аккаунта', kind: 'write',
    description: 'Отправляет запрос на передачу домена, лежащего в Рег.ру на чужом партнёрском аккаунте, на ваш. Только партнёры «Партнёр 2» и выше; владелец должен принять.',
    input: { domains: domainsList },
    run: async (a, rc) => summarize(await rc.call('domain/request_to_transfer', { domains: dn(a.domains) }, { write: true })),
  }),
];
