import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { RegruClient } from './regru.ts';
import { register } from './tool.ts';
import { accountTools } from './tools/account.ts';
import { domainTools } from './tools/domains.ts';
import { dnsTools } from './tools/dns.ts';

export const ALL_TOOLS = [...accountTools, ...domainTools, ...dnsTools];

const INSTRUCTIONS = 'Рег.ру (REG.API 2), только домены: проверка и регистрация, продление, перенос, контакты, DNS-серверы, DNS-записи зоны, DNSSEC. ' +
  'Начни с regru_domains_list (домены аккаунта) или regru_domain_check (свободно ли имя), цены: regru_prices. ' +
  'ПЛАТНЫЕ операции (regru_domain_register, regru_domain_renew, regru_transfer_in) выполняй только по явной просьбе пользователя, назвав домен, срок и цену. ' +
  'Необратимые и опасные (regru_dns_clear, regru_nss_set, regru_delegation_set, regru_transfer_to_account) — только по прямой просьбе. ' +
  'DNS-записи редактируются, только если домен на ns1.reg.ru/ns2.reg.ru (regru_nss_get). ' +
  'При ошибке читай её текст: там написано, можно ли повторить. Сначала regru_whoami, если что-то не работает: частая причина — IP сервера не добавлен в «Настройки API».';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** One stateless MCP exchange; BYOK keys arrive as X-Regru-Username / X-Regru-Password from the router. */
export async function handleMcp(req: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (req.method !== 'POST') {
    return json(405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: stateless server, POST only' }, id: null });
  }
  const username = req.headers.get('x-regru-username')?.trim();
  const password = req.headers.get('x-regru-password');
  if (!username || !password) {
    return json(401, {
      jsonrpc: '2.0', id: null,
      error: { code: -32001, message: 'Нет ключей Рег.ру: нужны заголовки X-Regru-Username и X-Regru-Password (BYOK в роутере).' },
    });
  }
  const server = new McpServer({ name: 'regru', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  register(server, new RegruClient({ username, password }, fetchImpl), ALL_TOOLS);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await server.close();
  }
}
