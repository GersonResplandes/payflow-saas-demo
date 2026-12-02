import { applyMercadoPagoPaymentUpdate, mapMercadoPagoStatus } from "@/lib/payments";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: { $transaction: jest.fn() },
}));

const tx = {
  payment: { findFirst: jest.fn(), update: jest.fn() },
  subscription: { upsert: jest.fn() },
  webhookEvent: { update: jest.fn() },
};

const localPayment = {
  id: "local-payment-id",
  userId: "user-1",
  planId: "plan-pro",
  mercadoPagoPaymentId: null as string | null,
  amountCents: 4990,
  currency: "BRL",
  plan: { priceCents: 4990, currency: "BRL" },
};

function approvedMercadoPagoPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 555,
    status: "approved",
    status_detail: "accredited",
    transaction_amount: 49.9,
    currency_id: "BRL",
    external_reference: localPayment.id,
    metadata: {
      payment_id: localPayment.id,
      plan_id: localPayment.planId,
      user_id: localPayment.userId,
    },
    ...overrides,
  };
}

beforeEach(() => {
  jest
    .mocked(prisma.$transaction)
    .mockImplementation(((callback: (client: typeof tx) => unknown) => callback(tx)) as never);
  tx.payment.findFirst.mockResolvedValue({ ...localPayment });
  tx.payment.update.mockImplementation(async ({ data }) => ({ ...localPayment, ...data }));
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("mapMercadoPagoStatus", () => {
  it.each([
    ["approved", "APPROVED"],
    ["rejected", "REJECTED"],
    ["cancelled", "CANCELLED"],
    ["canceled", "CANCELLED"],
    ["refunded", "REFUNDED"],
    ["in_process", "IN_PROCESS"],
    ["pending", "PENDING"],
    ["charged_back", "UNKNOWN"],
    [undefined, "UNKNOWN"],
  ])("mapeia %s para %s", (input, expected) => {
    expect(mapMercadoPagoStatus(input)).toBe(expected);
  });
});

describe("applyMercadoPagoPaymentUpdate", () => {
  it("aprova o pagamento e ativa a assinatura quando os dados conferem", async () => {
    const result = await applyMercadoPagoPaymentUpdate({
      mercadoPagoPayment: approvedMercadoPagoPayment(),
      webhookEventId: "event-1",
    });

    expect(result.status).toBe("APPROVED");
    expect(tx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: localPayment.id },
        data: expect.objectContaining({ mercadoPagoPaymentId: "555", status: "APPROVED" }),
      }),
    );
    expect(tx.subscription.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: localPayment.userId },
        create: expect.objectContaining({ planId: localPayment.planId, status: "ACTIVE" }),
      }),
    );
    expect(tx.webhookEvent.update).toHaveBeenCalledWith({
      where: { id: "event-1" },
      data: { processed: true, processedAt: expect.any(Date) },
    });
  });

  it("nao guarda dados pessoais do pagador no rawPayload", async () => {
    await applyMercadoPagoPaymentUpdate({
      mercadoPagoPayment: {
        ...approvedMercadoPagoPayment(),
        payer: { email: "pagador@example.com", identification: { number: "12345678900" } },
      } as never,
      webhookEventId: "event-1",
    });

    const { data } = tx.payment.update.mock.calls[0][0];
    expect(JSON.stringify(data.rawPayload)).not.toContain("pagador@example.com");
    expect(JSON.stringify(data.rawPayload)).not.toContain("12345678900");
  });

  describe("conferencia do pagamento aprovado", () => {
    it.each([
      ["valor menor que o do plano", { transaction_amount: 0.01 }, "valor aprovado divergente"],
      ["valor maior que o do plano", { transaction_amount: 499 }, "valor aprovado divergente"],
      ["valor ausente", { transaction_amount: null }, "valor aprovado divergente"],
      ["moeda diferente", { currency_id: "USD" }, "moeda divergente"],
      [
        "external_reference de outro pagamento",
        { external_reference: "outro-pagamento" },
        "external_reference divergente",
      ],
      [
        "metadata de outro usuario",
        {
          metadata: {
            payment_id: localPayment.id,
            plan_id: localPayment.planId,
            user_id: "user-2",
          },
        },
        "metadata.user_id divergente",
      ],
      [
        "metadata de outro plano",
        {
          metadata: {
            payment_id: localPayment.id,
            plan_id: "plan-business",
            user_id: localPayment.userId,
          },
        },
        "metadata.plan_id divergente",
      ],
    ])("marca como UNKNOWN e nao ativa a assinatura com %s", async (_label, overrides, reason) => {
      const result = await applyMercadoPagoPaymentUpdate({
        mercadoPagoPayment: approvedMercadoPagoPayment(overrides),
        webhookEventId: "event-1",
      });

      expect(result.status).toBe("UNKNOWN");
      expect(tx.subscription.upsert).not.toHaveBeenCalled();
      expect(tx.webhookEvent.update).toHaveBeenCalledWith({
        where: { id: "event-1" },
        data: expect.objectContaining({
          processed: true,
          error: expect.stringContaining(reason),
        }),
      });
    });

    it("aceita a moeda em caixa diferente", async () => {
      const result = await applyMercadoPagoPaymentUpdate({
        mercadoPagoPayment: approvedMercadoPagoPayment({ currency_id: "brl" }),
        webhookEventId: "event-1",
      });

      expect(result.status).toBe("APPROVED");
    });

    it("rejeita quando o pagamento local ja esta vinculado a outro id do Mercado Pago", async () => {
      tx.payment.findFirst.mockResolvedValue({ ...localPayment, mercadoPagoPaymentId: "999" });

      const result = await applyMercadoPagoPaymentUpdate({
        mercadoPagoPayment: approvedMercadoPagoPayment(),
        webhookEventId: "event-1",
      });

      expect(result.status).toBe("UNKNOWN");
      expect(tx.subscription.upsert).not.toHaveBeenCalled();
      // Nao sobrescreve o vinculo original.
      expect(tx.payment.update.mock.calls[0][0].data).not.toHaveProperty("mercadoPagoPaymentId");
    });
  });

  it("atualiza status nao aprovado sem ativar assinatura", async () => {
    const result = await applyMercadoPagoPaymentUpdate({
      mercadoPagoPayment: approvedMercadoPagoPayment({ status: "rejected", transaction_amount: 1 }),
      webhookEventId: "event-1",
    });

    expect(result.status).toBe("REJECTED");
    expect(tx.subscription.upsert).not.toHaveBeenCalled();
  });

  it("falha quando o pagamento do Mercado Pago nao tem id", async () => {
    await expect(
      applyMercadoPagoPaymentUpdate({
        mercadoPagoPayment: approvedMercadoPagoPayment({ id: undefined }),
        webhookEventId: "event-1",
      }),
    ).rejects.toThrow("sem identificador");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("falha quando nao encontra o pagamento local", async () => {
    tx.payment.findFirst.mockResolvedValue(null);

    await expect(
      applyMercadoPagoPaymentUpdate({
        mercadoPagoPayment: approvedMercadoPagoPayment(),
        webhookEventId: "event-1",
      }),
    ).rejects.toThrow("Pagamento local nao encontrado");
    expect(tx.payment.update).not.toHaveBeenCalled();
  });
});
