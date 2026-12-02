# Deploy: Vercel + Neon + Mercado Pago (modo teste)

Guia para publicar o PayFlow com uma URL HTTPS fixa, banco PostgreSQL gerenciado e
webhook do Mercado Pago apontando para a aplicacao publicada. Todo o fluxo usa
credenciais de **teste**: nenhum dinheiro real circula.

```text
Usuario -> Vercel (Next.js, regiao gru1 / Sao Paulo) -> Neon (PostgreSQL, sa-east-1)
                     ^
                     | webhook assinado (x-signature)
               Mercado Pago (conta vendedora de teste)
```

## Ordem recomendada

1. Criar o banco no Neon e aplicar migrations + seed.
2. Criar o projeto na Vercel com as variaveis de ambiente.
3. Configurar o webhook no Mercado Pago com a URL publica.
4. Atualizar o segredo do webhook na Vercel e fazer redeploy.
5. Testar o pagamento de ponta a ponta.

## 1. Banco de dados (Neon)

1. Crie uma conta em [neon.com](https://neon.com) e um projeto novo.
2. Escolha a regiao **AWS South America East 1 (Sao Paulo)**, a mesma regiao das
   funcoes da Vercel definida em `vercel.json` (`gru1`).
3. Em **Connect**, copie duas connection strings:
   - **Pooled** (host com `-pooler`): vai em `DATABASE_URL`. E a conexao usada
     pela aplicacao em runtime.
   - **Direct** (desative "Connection pooling"): vai em `DIRECT_URL`. E usada
     apenas pelas migrations do Prisma.

   As duas precisam terminar com `?sslmode=require`.

4. Na sua maquina, aplique as migrations e o seed no banco do Neon:

   ```bash
   DATABASE_URL="<pooled>" DIRECT_URL="<direct>" npm run db:deploy
   ```

   No Windows PowerShell:

   ```powershell
   $env:DATABASE_URL="<pooled>"; $env:DIRECT_URL="<direct>"; npm run db:deploy
   ```

   `db:deploy` roda `prisma migrate deploy` (aplica apenas migrations ja
   versionadas, sem gerar novas) e `prisma db seed` (upsert dos planos Free, Pro
   e Business, seguro para rodar mais de uma vez).

   Feche o terminal depois, para as variaveis nao ficarem na sessao.

## 2. Aplicacao (Vercel)

1. Entre em [vercel.com](https://vercel.com) com o GitHub e clique em
   **Add New > Project**.
2. Importe o repositorio `payflow-saas-demo`. O framework Next.js e detectado
   automaticamente. Nao altere o build command: `npm run build` ja executa
   `prisma generate` antes do `next build`.
3. Antes do primeiro deploy, defina o nome do projeto. A URL de producao sera
   `https://<nome-do-projeto>.vercel.app`.
4. Em **Environment Variables**, cadastre para o ambiente **Production**:

   | Variavel                              | Valor                                                   |
   | ------------------------------------- | ------------------------------------------------------- |
   | `APP_URL`                             | `https://<nome-do-projeto>.vercel.app` (sem `/` no fim) |
   | `DATABASE_URL`                        | connection string **pooled** do Neon                    |
   | `SESSION_SECRET`                      | valor aleatorio com 32+ caracteres (comando abaixo)     |
   | `MERCADO_PAGO_ACCESS_TOKEN`           | Access Token da conta vendedora de teste (passo 3)      |
   | `NEXT_PUBLIC_MERCADO_PAGO_PUBLIC_KEY` | Public Key da conta vendedora de teste (passo 3)        |
   | `MERCADO_PAGO_WEBHOOK_SECRET`         | provisoriamente `pendente`; o valor real vem no passo 3 |

   Para gerar o `SESSION_SECRET`:

   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
   ```

   `DIRECT_URL` nao precisa ir para a Vercel: as migrations rodam pela sua
   maquina (passo 1), nao no build.

5. Clique em **Deploy**. Ao final, abra a URL e confira se a landing page, o
   cadastro e o login funcionam (eles ja usam o banco do Neon).

## 3. Mercado Pago (credenciais e webhook de teste)

1. Em [Mercado Pago Developers](https://www.mercadopago.com.br/developers/panel/app),
   crie uma aplicacao do tipo **Checkout Pro**.
2. Em **Contas de teste**, crie duas contas: uma **vendedora** e uma
   **compradora**, ambas no Brasil
   ([documentacao](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro/test-integration)).
3. Em uma janela anonima, entre com a conta **vendedora de teste**, crie uma
   aplicacao nela e copie as **credenciais de producao dessa conta de teste**
   (`APP_USR-...`). Elas vao em `MERCADO_PAGO_ACCESS_TOKEN` e
   `NEXT_PUBLIC_MERCADO_PAGO_PUBLIC_KEY`. Como pertencem a uma conta de teste,
   nao movimentam dinheiro real.
4. Ainda na aplicacao da conta vendedora de teste, abra **Webhooks > Configurar
   notificacoes**:
   - URL de producao: `https://<nome-do-projeto>.vercel.app/api/webhooks/mercadopago`
   - Evento: **Pagamentos**
   - Salve e copie a **assinatura secreta** gerada.
5. Na Vercel, troque `MERCADO_PAGO_WEBHOOK_SECRET` pelo valor copiado e ajuste
   as credenciais do item 3. Em **Deployments**, faca **Redeploy** do ultimo
   deploy: variaveis novas so valem a partir de um novo deploy.

O webhook do painel e o `notification_url` enviado em cada preferencia apontam
para a mesma rota. Notificacoes repetidas sao tratadas pela idempotencia em
`WebhookEvent` e nao reprocessam o pagamento.

## 4. Teste de ponta a ponta

1. Abra a URL publicada, crie uma conta e entre no dashboard.
2. Escolha o plano **Pro** e siga para o checkout.
3. Pague logado com a conta **compradora de teste**, usando um
   [cartao de teste](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro/test-integration)
   com o nome do titular `APRO` (pagamento aprovado).
4. Volte ao dashboard: a assinatura deve aparecer como ativa depois que o webhook
   for processado.
5. Para conferir o caminho do webhook:
   - Vercel > projeto > **Logs**: requisicao `POST /api/webhooks/mercadopago` com
     status 200.
   - Neon > **Tables**: registros em `WebhookEvent` (`processed = true`),
     `Payment` com status `APPROVED` e `Subscription` com status `ACTIVE`.
   - Mercado Pago > Webhooks: o painel mostra as entregas e permite simular uma
     notificacao.

## Problemas comuns

| Sintoma                                               | Causa provavel e correcao                                                                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook responde 401                                  | `MERCADO_PAGO_WEBHOOK_SECRET` diferente do painel, webhook configurado em outra aplicacao/conta ou falta de redeploy apos trocar a variavel.      |
| Erro `Variaveis de ambiente invalidas ou ausentes`    | Alguma variavel faltando no ambiente Production da Vercel. O nome das variaveis ausentes aparece na mensagem, nos logs.                           |
| `SESSION_SECRET precisa ter pelo menos 32 caracteres` | Gere um novo valor com o comando do passo 2.                                                                                                      |
| Erro de conexao com o banco                           | Connection string sem `?sslmode=require`, ou `DATABASE_URL` com a string direta em vez da pooled.                                                 |
| `prisma migrate deploy` trava ou falha                | `DIRECT_URL` ausente ou apontando para o host `-pooler`.                                                                                          |
| Checkout retorna erro de credencial                   | Access Token da conta errada. Use as credenciais da conta **vendedora de teste**, e pague com a conta **compradora de teste**, nunca com a mesma. |
| Plano nao aparece no dashboard                        | Seed nao foi executado no banco do Neon. Rode o passo 1.4 de novo.                                                                                |
| Redirect de volta vai para `localhost`                | `APP_URL` nao foi configurada ou o deploy e anterior a ela.                                                                                       |

## Seguranca

- Nenhum segredo fica no repositorio. Valores reais existem apenas na Vercel e no
  seu terminal durante o `db:deploy`.
- `MERCADO_PAGO_ACCESS_TOKEN` e `MERCADO_PAGO_WEBHOOK_SECRET` sao lidos somente no
  servidor. Apenas `NEXT_PUBLIC_MERCADO_PAGO_PUBLIC_KEY` vai para o navegador.
- O cookie de sessao usa `secure` em producao (`NODE_ENV=production` na Vercel).
- Mantenha a demo com credenciais de teste. Trocar para credenciais reais exige
  revisar termos, politica de privacidade e tratamento de dados pessoais.
