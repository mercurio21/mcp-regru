import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleMcp, ALL_TOOLS } from '../src/server.ts';
import { clean, summarize } from '../src/regru.ts';
import { dn } from '../src/tools/common.ts';

type Call = { url: URL; form: URLSearchParams; input: Record<string, unknown> };

function fakeRegru(routes: Record<string, (c: Call) => unknown>) {
  const calls: Call[] = [];
  const impl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const form = new URLSearchParams(String(init?.body ?? ''));
    const c = { url, form, input: JSON.parse(form.get('input_data') ?? '{}') };
    calls.push(c);
    const h = routes[url.pathname.replace('/api/regru2/', '')];
    const body = h ? h(c) : { result: 'error', error_code: 'NO_SUCH_COMMAND', error_text: 'nope' };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { impl, calls };
}

let n = 0;
function rpc(method: string, params: unknown, headers: Record<string, string> = { 'x-regru-username': 'u', 'x-regru-password': 'p' }): Request {
  return new Request('http://x/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }),
  });
}
const call = (name: string, args: unknown) => rpc('tools/call', { name, arguments: args });
const text = async (res: Response) => (await res.json()).result.content[0].text as string;

test('tools/list: unique names, annotations, no hosting tools', async () => {
  const body = await (await handleMcp(rpc('tools/list', {}))).json();
  const tools = body.result.tools as Array<{ name: string; annotations: Record<string, boolean> }>;
  assert.equal(tools.length, ALL_TOOLS.length);
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
  assert.ok(tools.every((t) => t.name.startsWith('regru_')));
  assert.ok(!tools.some((t) => /hosting|folder|bill|shop/.test(t.name)));
  assert.equal(tools.find((t) => t.name === 'regru_dns_clear')!.annotations.destructiveHint, true);
  assert.equal(tools.find((t) => t.name === 'regru_domains_list')!.annotations.readOnlyHint, true);
});

test('missing credentials -> 401 naming the headers', async () => {
  const res = await handleMcp(rpc('tools/list', {}, {}));
  assert.equal(res.status, 401);
  assert.match((await res.json()).error.message, /X-Regru-Username/);
});

test('GET -> 405', async () => {
  assert.equal((await handleMcp(new Request('http://x/mcp', { method: 'GET' }))).status, 405);
});

test('clean drops empty values, keeps 0 and false', () => {
  assert.deepEqual(clean({ a: 1, b: undefined, c: '', d: 0, e: [{ f: null, g: 'x' }], h: false }), { a: 1, d: 0, e: [{ g: 'x' }], h: false });
});

test('dn normalizes and rejects junk', () => {
  assert.deepEqual(dn(['https://Example.RU/path']), [{ dname: 'example.ru' }]);
  assert.throws(() => dn(['not a domain']));
});

test('summarize adds per-domain hints', () => {
  const s = summarize({ domains: [{ dname: 'a.ru', result: 'success' }, { dname: 'b.ru', result: 'error', error_code: 'DOMAIN_NOT_FOUND', error_text: 'x' }] }) as { summary: string; domains: Array<{ hint?: string }> };
  assert.match(s.summary, /1 из 2/);
  assert.match(s.domains[1].hint!, /не найден/);
});

test('domains_list sends credentials as form, filters and sorts', async () => {
  const f = fakeRegru({
    'service/get_list': () => ({ result: 'success', answer: { services: [
      { dname: 'b.ru', expiration_date: '2027-02-01', state: 'A', service_id: '2' },
      { dname: 'a.ru', expiration_date: '2027-01-01', state: 'A', service_id: '1' },
      { dname: 'c.com', expiration_date: '2028-01-01', state: 'S', service_id: '3' },
    ] } }),
  });
  const res = await handleMcp(call('regru_domains_list', { name_contains: '.ru' }), f.impl);
  const out = JSON.parse(await text(res));
  assert.deepEqual(out.services.map((s: { dname: string }) => s.dname), ['a.ru', 'b.ru']);
  assert.equal(out.total_on_account, 3);
  assert.equal(f.calls[0].form.get('username'), 'u');
  assert.equal(f.calls[0].form.get('password'), 'p');
  assert.equal(f.calls[0].url.search, '');
  assert.equal(f.calls[0].input.servtype, 'domain');
});

test('register: needs contacts, defaults to Reg.ru NS, sends ok_if_no_money', async () => {
  const f = fakeRegru({ 'domain/create': () => ({ result: 'success', answer: { bill_id: '1', payment: '199', domains: [{ dname: 'x.ru', result: 'success', service_id: '9' }] } }) });
  const bad = await (await handleMcp(call('regru_domain_register', { domain: 'x.ru', period: 1 }), f.impl)).json();
  assert.equal(bad.result.isError, true);
  assert.equal(f.calls.length, 0);
  const res = await handleMcp(call('regru_domain_register', { domain: 'X.ru', period: 1, profile_type: 'RU.PP', profile_name: 'me', ok_if_no_money: true }), f.impl);
  const out = JSON.parse(await text(res));
  assert.equal(out.bill_id, '1');
  const sent = f.calls[0].input;
  assert.equal(sent.domain_name, 'x.ru');
  assert.deepEqual(sent.nss, { ns0: 'ns1.reg.ru', ns1: 'ns2.reg.ru' });
  assert.equal(sent.ok_if_no_money, 1);
  assert.equal(sent.profile_type, 'RU.PP');
  assert.equal(sent.contacts, undefined);
});

test('nss_set builds ns0..ns3 + ips', async () => {
  const f = fakeRegru({ 'domain/update_nss': () => ({ result: 'success', answer: { domains: [{ dname: 'x.ru', result: 'success' }] } }) });
  await handleMcp(call('regru_nss_set', { domains: ['x.ru'], nss: [{ ns: 'ns1.x.ru', ips: ['1.2.3.4', '5.6.7.8'] }, { ns: 'ns2.x.ru' }] }), f.impl);
  assert.deepEqual(f.calls[0].input.nss, { ns0: 'ns1.x.ru', ns0ip: '1.2.3.4,5.6.7.8', ns1: 'ns2.x.ru' });
});

test('dns add_a maps to zone/add_alias', async () => {
  const f = fakeRegru({ 'zone/add_alias': () => ({ result: 'success', answer: { domains: [{ dname: 'x.ru', result: 'error', error_code: 'DOMAIN_IS_NOT_USE_REGRU_NSS', error_text: 'no' }] } }) });
  const res = await handleMcp(call('regru_dns_add_a', { domains: ['x.ru'], subdomain: 'www', ipaddr: '1.1.1.1' }), f.impl);
  assert.equal(f.calls[0].input.subdomain, 'www');
  assert.equal(f.calls[0].input.ipaddr, '1.1.1.1');
  assert.match(await text(res), /ns1\.reg\.ru/);
});

test('top-level API error becomes isError with advice', async () => {
  const f = fakeRegru({ 'user/get_balance': () => ({ result: 'error', error_code: 'ACCESS_DENIED_FROM_IP', error_text: 'Access to API from this IP denied' }) });
  const body = await (await handleMcp(call('regru_balance', {}), f.impl)).json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /IP/);
  assert.match(body.result.content[0].text, /Повтор не поможет/);
});

test('network failure on a write says it may have applied', async () => {
  const boom: typeof fetch = async () => { throw new Error('timeout'); };
  const body = await (await handleMcp(call('regru_domain_renew', { domains: ['x.ru'], period: 1 }), boom)).json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /МОГЛА выполниться/);
  const read = await (await handleMcp(call('regru_balance', {}), boom)).json();
  assert.match(read.result.content[0].text, /безопасно повторить/);
});

test('prices filters zones and adds idn variants', async () => {
  const f = fakeRegru({ 'domain/get_prices': () => ({ result: 'success', answer: { currency: 'RUR', price_group: 'Retail', prices: { ru: { reg_price: '199' }, '__idn.com': { reg_price: '900' }, com: { reg_price: '450' }, su: {} } } }) });
  const out = JSON.parse(await text(await handleMcp(call('regru_prices', { tlds: ['.com', 'zzz'] }), f.impl)));
  assert.deepEqual(Object.keys(out.prices).sort(), ['__idn.com', 'com']);
  assert.deepEqual(out.not_found, ['zzz']);
});
