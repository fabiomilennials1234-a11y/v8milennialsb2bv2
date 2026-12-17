# Toth OAuth 2.1 — go-live (Café Jurerê)

Estado: **construído e testado em unidade; NADA aplicado em prod, NADA deployado, NENHUMA chamada ao ERP feita.**
O ERP novo (`https://cafejurere.ddns.net:8443`, SCL/GON) substituiu `/toth/services` e `/flow/crm`
(o `:8080` está fora do ar desde ~13/11). Escopo: **clientes e pedidos**. Cobranças, produtos e
estoque ficam de fora por decisão do produto.

## O que o firewall do ERP pune (leia antes de qualquer teste)

O ERP bane o IP de origem — 30 dias, ou permanente se houver abuso — por: `curl`/`wget`/scanner,
caminho fora do contrato, falha de autenticação repetida. Só a GON desfaz (L3); bloqueio de aplicação é da SCL.
O código impõe por construção: allowlist `clientes`/`pedidos`, `User-Agent: TorqueCRM/1.0`, **nenhum 4xx é
repetido**, e falha que exige gente (`invalid_grant`, `invalid_client`, 403) abre o **disjuntor**
(`toth_connections.fx_breaker_until`) — nenhum sync fala com o ERP até alguém agir.

- **Não use Insomnia, curl, Postman nem scripts soltos.** A SCL liberou o Insomnia por mensagem, mas o manual proíbe;
  o caminho seguro é o próprio sistema (esta integração).
- O usuário do vínculo **pode gravar** no ERP (`incluirCliente`). O cliente de API recusa essa rota antes da rede.
- A Edge Function do Supabase **não tem IP fixo**. A GON libera por *faixa de IP*, não por User-Agent. Sem IP
  fixo de saída (relay) não há liberação por IP; a proteção hoje é só não disparar o firewall.

## Ordem de aplicação (migration ANTES das edges)

1. **Ledger de prod**: conferir que `20280222000000` não existe (colisão só aparece no apply).
2. Aplicar `supabase/migrations/20280222000000_toth_oauth_fx.sql` (Management API, **não** `db push`: arrasta pendentes).
3. **Provar os grants** por `pg_class.relacl` (não `role_table_grants`): `toth_oauth_tokens` e `toth_oauth_states`
   só `postgres`/`service_role`. Conferir também `toth_connection_secrets` (user/password agora NULLABLE).
4. Deploy das edges com `--import-map supabase/functions/deno.json`:
   `toth-fx-configure`, `toth-oauth-start`, `toth-oauth-callback` (`verify_jwt=false`, já no `config.toml`),
   e **depois** `toth-sync-clientes` e `toth-sync-pedidos` (leem `auth_mode`).
5. Segredos já existentes: `TOTH_ENCRYPTION_KEY`, `APP_URL`. Novo e não usado ainda: `TOTH_CREDENTIALS_PRIVATE_KEY_B64`
   (privada do envelope da SCL; não é lida por este código). `TOTH_OAUTH_REDIRECT_URI` só em dev.
6. Deploy do front.

`redirect_uri` cadastrada na SCL: `https://jsjsmuncfkbsbzqzqhfq.supabase.co/functions/v1/toth-oauth-callback`
(comparada pelo texto exato).

## Primeira execução (produção; não há homologação)

1. Tela do ERP → Conexão OAuth: origem `https://cafejurere.ddns.net:8443`, `client_id`, `client_secret`
   (pacote cifrado da SCL, `credenciais..txt`), e o **certificado** se o TLS continuar autoassinado.
2. **Vincular usuário do ERP** → login na tela do próprio Toth → volta com `toth=linked`.
3. **Prévia primeiro**: `toth-sync-clientes` com `{"dry_run": true, "max_clients": 25}` (1 página). Não grava.
   Conferir: forma da resposta (`data/page/hasNext`), campos mapeados, `hasNext`.
4. Só então sync real. Reativar os crons (jobs `toth-sync-clientes` 143; pedidos não tem cron) **depois** de dois
   syncs manuais bons. **Os crons de cobranças (144 e 169) ficam desativados — não reativar.**

## Incógnitas (nada disto foi medido com o servidor real)

| Incógnita | O que o código faz hoje |
|---|---|
| Corpo de `/clientes` com filtros (`marcas`, `diasCompras`, `cnpjs`): tipos array ou string? | Envia **só `page`**. Sem recorte, a carteira inteira (≈12,6 mil) é lida: 40 páginas de 25 por execução, retomando pelo `clientes_cursor`. |
| Campos de `/pedidos` além de `dataInicial/dataFinal/page` | Envia só esses três; **sem** `numeroInscricao` (campo desconhecido pode zerar o resultado com HTTP 200). |
| Tamanho da página de `/pedidos` e forma dos itens | Reusa o mapeador do Flow (chaves em caixa baixa). Conferir na prévia. |
| Certificado TLS | **Confirmado: certificado válido de CA pública** em `https://cafejurere.ddns.net:8443` (não autoassinado). Deixar o certificado em branco na tela; vale a cadeia pública do runtime. `fx_ca_pem` é um caminho opcional que não deve ser usado. Se a conexão falhar por certificado, **não** colar um certificado para "fazer funcionar": o problema é da GON/SCL (cadeia incompleta ou nome errado). |
| Limite de requisições | "Folgado", mas erro (400/404) tolera menos. Por isso nenhum 4xx é repetido. |

## Rollback

`supabase/migrations/rollback/20280222000000_toth_oauth_fx.sql` — **primeiro** republicar as edges sem as colunas,
**depois** o SQL. Destrói tokens e states (o vínculo precisa ser refeito).

## Vínculo caiu?

`fx_link_status = link_required` ou disjuntor aberto: a tela mostra o motivo (`invalid_grant` → revincular;
`invalid_client` → credencial errada; `forbidden` → falar com a SCL). **Reativar** só depois de corrigir a causa.
O refresh token vale 30 dias a partir da última renovação: com o cron de clientes diário ele nunca expira por inatividade.
