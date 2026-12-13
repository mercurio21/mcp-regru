# mcp-regru

MCP-сервер Рег.ру (REG.API 2) только для доменов: проверка и регистрация, продление, перенос, контакты, NS, DNS-записи, DNSSEC. Хостинг, SSL, папки, счета и магазин доменов намеренно не входят. 48 инструментов `regru_*`; платные помечены в описании, опасные имеют `destructiveHint`.

## Как это работает
- Stateless MCP по HTTP (JSON, без SSE) в Yandex Cloud Function за API Gateway, как `mcp-yandex-webmaster`.
- Ключей на сервере нет. Роутер хранит BYOK-пару и шлёт её заголовками `X-Regru-Username` и `X-Regru-Password` (`auth_type: none`, `mcp_info.byok_fields`).
- Пароль: основной пароль аккаунта или отдельный пароль для API («Настройки API» в личном кабинете). Лучше отдельный.
- **REG.API пускает только с разрешённых IP** («Настройки API → разрешённые IP»); без IP работа невозможна (`ACCESS_DENIED_FROM_IP`). У Cloud Function нет фиксированного исходящего адреса: нужен NAT-шлюз с постоянным IP или другой хост (см. issue).
- Проверка без ключей: `username=test, password=test` — песочница, ничего не делает и не списывает деньги.

## Состав
- Аккаунт и поиск: `whoami`, `balance`, `domain_check`, `domain_suggest`, `prices`, `premium_prices`, `tld_info`, `deleted_domains`.
- Домены: список, сведения и контакты, регистрация, продление, автопродление, смена контактов, скрытие whois, NS (чтение/смена, glue), делегирование, подтверждение email gTLD, загрузка документов.
- Перенос: в Рег.ру (`transfer_in`, статус, правка authinfo), между аккаунтами (передать, входящие, принять/отклонить, запросить).
- DNS: записи, A/AAAA/CNAME/MX/TXT/NS/SRV/CAA/HTTPS, удаление, пакет (`zone/update_records`), TTL, очистка зоны.
- DNSSEC: статус, записи, включить/выключить, смена KSK/ZSK, передача DS в реестр.

Не вошло: `domain/get_rereg_data`, `set_rereg_bids`, `get_user_rereg_bids` (аукционы освобождающихся доменов), `order_trustee`, `download_certificate`, `zone/tune_forwarding|parking` (веб-форвардинг и парковка — это услуги, не домены), `user/create`.

## Разработка
```
npm ci && npm run check && npm test && npm run build
npm run dev   # http://127.0.0.1:8787/mcp
```

## Деплой
Пуш в `main` → GitHub Actions: проверки, тесты, сборка, деплой функции и шлюза в Yandex Cloud, смоук-тест `tools/list`. Нужны секрет `YC_SA_JSON_CREDENTIALS` и переменные `YC_FOLDER_ID`, `YC_FUNCTION_NAME`, `YC_GATEWAY_NAME`.
