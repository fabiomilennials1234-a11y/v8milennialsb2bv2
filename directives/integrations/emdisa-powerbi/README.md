# Emdisa · Compras do Power BI → Torque (n8n)

Todo dia, depois que o Power BI atualiza (~12:46), o n8n lê quem comprou e chama
`erp_aplicar_compras_bi`. A função marca como comprador o lead que comprou **depois**
de entrar no CRM. A regra mora no banco; o n8n só transporta.

```
Schedule 13:30 ─► Config ─► Montar DAX ─► Power BI executeQueries ─► Montar lote ─► Torque RPC ─► Resumo
                                          (OAuth2 client credentials)             (service_role)
```

## Regra (migration `20280214000000_erp_aplicar_compras_bi.sql`)

| | |
|---|---|
| Casamento | CNPJ/CPF do BI (só dígitos) = campo personalizado `CNPJ:` do lead |
| Elegível | `ultima_compra` > dia (São Paulo) em que o lead foi criado |
| Tipo | `cadastro` no ERP ≥ dia do lead → **novo**; senão **antigo** |
| Efeito | move a entrada mais recente do lead no funil · etiqueta `Comprado` · campo `Data da última compra` |
| Modo só-etiqueta | `etapa_novo`/`etapa_antigo` vazios: não move; a etiqueta aciona o fluxo `Emdisa \| Compra confirmada` |
| Idempotente | repetir o lote não muda nada; a data só cresce; lead já vendido não é movido de novo |
| Ignora | linha sem `ultima_compra`, CNPJ ≠ 11/14 dígitos, CNPJ só de zeros |

`p_dry_run = true` devolve o resumo e o `detalhe` por lead sem escrever nada.

## Antes de ligar (tudo do lado da Emdisa/Microsoft, nada disso eu consigo fazer)

1. **Segredo do app** `d81ae755-47e8-4f9f-9eba-637c1b6512c1` (tenant `792465da-52eb-4d28-afd4-ad407c18dbde`).
   Entra só no cofre de credenciais do n8n. Nunca no chat, no repositório ou no JSON do workflow.
2. **Tenant admin do Power BI** → *Configurações do locatário*:
   - "Permitir que entidades de serviço usem as APIs do Power BI" **ligado** para um grupo de segurança que contenha o app;
   - "Dataset Execute Queries REST API" **ligado**.
3. **Workspace "Target BI"** (`5986fc92-…`): adicionar o app como **Membro** (ou Colaborador).
4. **Modelo "Target BI"** (`8431ce75-…`): o app precisa de permissão **Build** (o Membro do workspace já tem).
5. Conta de teste de 18 dias do Power BI pode expirar. Se a consulta passar a falhar com 401/403 do nada, comece por aí.

Só leitura: `executeQueries` não escreve no Power BI.

## Credenciais no n8n

| Nome | Tipo | Configuração |
|---|---|---|
| `Power BI Emdisa (client credentials)` | OAuth2 API | Grant Type **Client Credentials**; Access Token URL `https://login.microsoftonline.com/792465da-52eb-4d28-afd4-ad407c18dbde/oauth2/v2.0/token`; Client ID `d81ae755-…`; Client Secret *(o segredo)*; Scope `https://analysis.windows.net/powerbi/api/.default`; Authentication **Body** |
| `Torque service_role (apikey + Authorization)` | Custom Auth | `{"headers":{"apikey":"<service_role>","Authorization":"Bearer <service_role>"}}` |

A `service_role` é do projeto de **produção** (`jsjsmuncfkbsbzqzqhfq`). A função só dá EXECUTE a ela.

## Subir, em ordem

1. Migration em produção (a função não existe lá ainda; ver "Estado").
2. Importar `emdisa-bi-compras.workflow.json` no n8n e ligar as duas credenciais.
3. **Descobrir o modelo**: habilitar o nó `Descobrir modelo (rodar à mão, 1x)`, executar só ele,
   anotar tabela e colunas de *CNPJ*, *Data Cadastro* e *Data Última Compra*, desabilitar o nó.
   Os nomes que aparecem no relatório podem ser apelidos do visual, e os do modelo podem ser outros.
4. Preencher `tabela`, `col_cnpj`, `col_cadastro`, `col_ultima_compra` no nó `Config`.
5. Executar com `dry_run = true` e conferir o resumo/`detalhe`:
   `casados` e `elegiveis` coerentes com o que o BI mostra, nenhum lead inesperado.
6. Trocar `dry_run` para `false`, executar uma vez à mão, conferir no CRM. Só então **ativar** o workflow.

## DAX gerado (pelo nó `Montar DAX`)

```dax
DEFINE VAR _corte = TODAY() - 180
EVALUATE SELECTCOLUMNS(
  FILTER('<tabela>', NOT ISBLANK('<tabela>'[<ultima_compra>]) && '<tabela>'[<ultima_compra>] >= _corte),
  "cnpj", '<tabela>'[<cnpj>], "cadastro", '<tabela>'[<cadastro>], "ultima_compra", '<tabela>'[<ultima_compra>])
```

Janela de 180 dias: mantém a resposta abaixo do limite do `executeQueries` (100 mil linhas / 1 milhão de valores)
e basta, porque o lote roda todo dia e a função é idempotente. O nó aborta se o BI devolver 0 linhas.

## Limites e armadilhas

- `executeQueries`: 100 mil linhas ou 1 milhão de valores por consulta, 120 requisições/min por usuário.
- Cliente com vários e-mails aparece em várias linhas no BI; a função agrupa por CNPJ (menor cadastro, maior compra).
- Só casa quem tem `CNPJ:` válido no lead (~52% dos leads da Emdisa em 10/12/2026).
- Lead com duas entradas no mesmo funil: move só a mais recente.
- `Vendido cliente novo` é etapa **aberta** no banco (não encerra o card). `Comprou` e `Vendido` são `won`.

## Estado (10/12/2026)

- Função validada em produção dentro de transação com ROLLBACK (modo normal, só-etiqueta, erros de parâmetro,
  idempotência, estados desfeitos e refeitos). **Não aplicada em produção.**
- 10 leads já marcados à mão no mesmo dia, com as mesmas regras, nas etapas `Vendido cliente novo/antigo`.
- O workflow `Emdisa | Compra confirmada` (tag `Comprado` → `Comprou`) já existe e está ativo. Disparou 10 vezes
  e terminou sem mover ninguém, porque os leads já estavam em `Vendido cliente …`.
