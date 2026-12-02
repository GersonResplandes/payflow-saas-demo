import { NextRequest } from "next/server";

import { POST } from "@/app/api/webhooks/mercadopago/route";
import { fetchMercadoPagoPayment } from "@/lib/mercado-pago";
import { applyMercadoPagoPaymentUpdate } from "@/lib/payments";
import { prisma } from "@/lib/prisma";

import { signWebhook } from "../helpers/mercado-pago-signature";

jest.mock("@/lib/prisma", () => ({
  prisma: { webhookEvent: { create: jest.fn(), update: jest.fn() } },
}));

jest.mock("@/lib/mercado-pago", () => ({
  ...jest.requireActual("@/lib/mercado-pago"),
  fetchMercadoPagoPayment: jest.fn(),
}));

jest.mock("@/lib/payments", () => ({
  applyMercadoPagoPaymentUpdate: jest.fn(),
}));

const webhookEvent = jest.mocked(prisma.webhookEvent);
const fetchPayment = jest.mocked(fetchMercadoPagoPayment);
const applyUpdate = jest.mocked(applyMercadoPagoPaymentUpdate);

const dataId = "123456789";
const requestId = "req-abc-123";

function webhookRequest(options: {
  body?: unknown;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  signature?: string | null;
}) {
  const url = new URL("http://localhost:3000/api/webhooks/mercadopago");
  for (const [key, value] of Object.entries(
    options.query ?? { "data.id": dataId, type: "payment" },
  )) {
    url.searchParams.set(key, value);
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-request-id": requestId,
    ...options.headers,
  };

  const signature =
    options.signature === undefined
      ? signWebhook({ dataId, requestId: headers["x-request-id"] }).header
      : options.signature;
  if (signature !== null) headers["x-signature"] = signature;

  return new NextRequest(url, {
    method: "POST",
    headers,
    body: JSON.stringify(
      options.body ?? {
        id: 98765,
        type: "payment",
        action: "payment.updated",
        data: { id: dataId },
      },
    ),
  });
}

/**
 * Simula a constraint @@unique([provider, externalEventId]) do Postgres,
 * lancando o mesmo erro P2002 que o Prisma lanca.
 */
function useInMemoryWebhookEvents() {
  const keys = new Set<string>();
  let sequence = 0;

  webhookEvent.create.mockImplementation((async ({ data }: { data: Record<string, string> }) => {
    const key = `${data.provider}:${data.externalEventId}`;
    if (keys.has(key)) {
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    }
    keys.add(key);
    sequence += 1;
    return { id: `event-${sequence}`, ...data };
  }) as never);

  return keys;
}

beforeEach(() => {
  webhookEvent.update.mockResolvedValue({} as never);
  fetchPayment.mockResolvedValue({ id: 555, status: "approved" } as never);
  applyUpdate.mockResolvedValue({ id: "local-payment-id", status: "APPROVED" } as never);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("POST /api/webhooks/mercadopago", () => {
  describe("assinatura", () => {
    it("processa uma notificacao assinada corretamente", async () => {
      useInMemoryWebhookEvents();

      const response = await POST(webhookRequest({}));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        received: true,
        paymentId: "local-payment-id",
        status: "APPROVED",
      });
      expect(fetchPayment).toHaveBeenCalledWith(dataId);
      expect(applyUpdate).toHaveBeenCalledWith({
        mercadoPagoPayment: { id: 555, status: "approved" },
        webhookEventId: "event-1",
      });
    });

    it.each([
      ["sem x-signature", { signature: null }],
      ["com segredo errado", { signature: signWebhook({ dataId, requestId, secret: "x" }).header }],
      ["sem x-request-id", { headers: { "x-request-id": "" } }],
      [
        "assinada para outro pagamento",
        { signature: signWebhook({ dataId: "111", requestId }).header },
      ],
    ])("retorna 401 %s e nao toca no banco", async (_label, options) => {
      const response = await POST(webhookRequest(options));

      expect(response.status).toBe(401);
      expect(webhookEvent.create).not.toHaveBeenCalled();
      expect(fetchPayment).not.toHaveBeenCalled();
    });

    it("usa o data.id da query string, que e o valor assinado pelo Mercado Pago", async () => {
      useInMemoryWebhookEvents();

      // Corpo aponta para outro pagamento, mas a assinatura cobre o data.id da query.
      const response = await POST(
        webhookRequest({ body: { id: 1, type: "payment", data: { id: "outro-id" } } }),
      );

      expect(response.status).toBe(200);
      expect(fetchPayment).toHaveBeenCalledWith(dataId);
    });

    it("retorna 401 para notificacao antiga reenviada (replay fora da janela)", async () => {
      const oldTs = String(Math.floor(Date.now() / 1000) - 60 * 60);

      const response = await POST(
        webhookRequest({ signature: signWebhook({ dataId, requestId, ts: oldTs }).header }),
      );

      expect(response.status).toBe(401);
      expect(webhookEvent.create).not.toHaveBeenCalled();
    });
  });

  describe("idempotencia", () => {
    it("processa a mesma notificacao apenas uma vez", async () => {
      useInMemoryWebhookEvents();

      const first = await POST(webhookRequest({}));
      const second = await POST(webhookRequest({}));

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      await expect(second.json()).resolves.toEqual({ received: true, duplicated: true });
      expect(fetchPayment).toHaveBeenCalledTimes(1);
      expect(applyUpdate).toHaveBeenCalledTimes(1);
    });

    it("usa o id do evento do provedor na chave quando ele existe", async () => {
      const keys = useInMemoryWebhookEvents();

      await POST(webhookRequest({}));

      expect([...keys]).toEqual(["mercadopago:payment.updated:123456789:event:98765"]);
    });

    it("usa o x-request-id na chave quando o corpo nao traz id do evento", async () => {
      const keys = useInMemoryWebhookEvents();

      await POST(webhookRequest({ body: { type: "payment", data: { id: dataId } } }));

      expect([...keys]).toEqual([`mercadopago:payment:123456789:request:${requestId}`]);
    });

    it("trata eventos diferentes do mesmo pagamento como notificacoes distintas", async () => {
      useInMemoryWebhookEvents();

      await POST(webhookRequest({ body: { id: 1, action: "payment.created" } }));
      await POST(webhookRequest({ body: { id: 2, action: "payment.updated" } }));

      expect(applyUpdate).toHaveBeenCalledTimes(2);
    });

    it("propaga erros de banco que nao sao de duplicidade", async () => {
      webhookEvent.create.mockRejectedValue(new Error("connection lost"));

      await expect(POST(webhookRequest({}))).rejects.toThrow("connection lost");
      expect(fetchPayment).not.toHaveBeenCalled();
    });
  });

  describe("roteamento e erros", () => {
    it("rejeita notificacao sem data.id, que nao pode ter a assinatura conferida", async () => {
      const response = await POST(
        webhookRequest({
          query: { type: "payment" },
          body: { type: "payment" },
          signature: "ts=1,v1=00",
        }),
      );

      expect(response.status).toBe(401);
      expect(webhookEvent.create).not.toHaveBeenCalled();
    });

    it("registra e ignora eventos que nao sao de pagamento", async () => {
      useInMemoryWebhookEvents();

      const response = await POST(
        webhookRequest({
          query: { "data.id": dataId, type: "merchant_order" },
          body: { id: 7, type: "merchant_order", data: { id: dataId } },
        }),
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ received: true, ignored: true });
      expect(webhookEvent.update).toHaveBeenCalledWith({
        where: { id: "event-1" },
        data: { processed: true, processedAt: expect.any(Date) },
      });
      expect(fetchPayment).not.toHaveBeenCalled();
    });

    it("grava o erro no evento e retorna 500 quando o processamento falha", async () => {
      useInMemoryWebhookEvents();
      applyUpdate.mockRejectedValue(
        new Error("Pagamento local nao encontrado para a notificacao."),
      );

      const response = await POST(webhookRequest({}));

      expect(response.status).toBe(500);
      expect(webhookEvent.update).toHaveBeenCalledWith({
        where: { id: "event-1" },
        data: { error: "Pagamento local nao encontrado para a notificacao." },
      });
    });

    it("grava o erro quando a consulta ao Mercado Pago falha", async () => {
      useInMemoryWebhookEvents();
      fetchPayment.mockRejectedValue(new Error("timeout"));

      const response = await POST(webhookRequest({}));

      expect(response.status).toBe(500);
      expect(applyUpdate).not.toHaveBeenCalled();
      expect(webhookEvent.update).toHaveBeenCalledWith({
        where: { id: "event-1" },
        data: { error: "timeout" },
      });
    });
  });
});
