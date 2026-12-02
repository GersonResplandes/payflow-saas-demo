import { validateMercadoPagoSignature } from "@/lib/mercado-pago";

import { signWebhook } from "../helpers/mercado-pago-signature";

const dataId = "123456789";
const requestId = "req-abc-123";

describe("validateMercadoPagoSignature", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("aceita uma assinatura HMAC-SHA256 valida", () => {
    const { header } = signWebhook({ dataId, requestId });

    expect(validateMercadoPagoSignature({ dataId, requestId, signature: header })).toBe(true);
  });

  it("aceita o header com espacos e campos fora de ordem", () => {
    const { ts, v1 } = signWebhook({ dataId, requestId });

    expect(
      validateMercadoPagoSignature({ dataId, requestId, signature: ` v1=${v1} , ts=${ts} ` }),
    ).toBe(true);
  });

  it("rejeita assinatura gerada com outro segredo", () => {
    const { header } = signWebhook({ dataId, requestId, secret: "outro-segredo" });

    expect(validateMercadoPagoSignature({ dataId, requestId, signature: header })).toBe(false);
  });

  it("rejeita quando o data.id foi adulterado", () => {
    const { header } = signWebhook({ dataId, requestId });

    expect(
      validateMercadoPagoSignature({ dataId: "999999999", requestId, signature: header }),
    ).toBe(false);
  });

  it("rejeita quando o x-request-id foi adulterado", () => {
    const { header } = signWebhook({ dataId, requestId });

    expect(
      validateMercadoPagoSignature({ dataId, requestId: "outro-request", signature: header }),
    ).toBe(false);
  });

  it("rejeita quando o ts do header nao e o mesmo usado no HMAC", () => {
    const { v1, ts } = signWebhook({ dataId, requestId });
    const tamperedTs = (Number(ts) + 1).toString();

    expect(
      validateMercadoPagoSignature({ dataId, requestId, signature: `ts=${tamperedTs},v1=${v1}` }),
    ).toBe(false);
  });

  it.each([
    ["header ausente", null],
    ["header vazio", ""],
    ["sem v1", "ts=1700000000"],
    ["sem ts", "v1=abcdef"],
    ["formato invalido", "assinatura-qualquer"],
    ["v1 com tamanho diferente", `ts=${Math.floor(Date.now() / 1000)},v1=abcd`],
    ["v1 nao hexadecimal", `ts=${Math.floor(Date.now() / 1000)},v1=${"z".repeat(64)}`],
  ])("rejeita %s", (_label, signature) => {
    expect(validateMercadoPagoSignature({ dataId, requestId, signature })).toBe(false);
  });

  it("rejeita quando falta data.id ou x-request-id", () => {
    const { header } = signWebhook({ dataId, requestId });

    expect(validateMercadoPagoSignature({ dataId: null, requestId, signature: header })).toBe(
      false,
    );
    expect(validateMercadoPagoSignature({ dataId, requestId: null, signature: header })).toBe(
      false,
    );
  });

  describe("protecao contra replay (tolerancia de 10 minutos no ts)", () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const nowSeconds = Math.floor(now.getTime() / 1000);

    beforeEach(() => {
      jest.useFakeTimers({ now });
    });

    it("aceita ts dentro da janela", () => {
      const { header } = signWebhook({ dataId, requestId, ts: String(nowSeconds - 9 * 60) });

      expect(validateMercadoPagoSignature({ dataId, requestId, signature: header })).toBe(true);
    });

    it("rejeita uma notificacao valida reenviada depois da janela", () => {
      const { header } = signWebhook({ dataId, requestId, ts: String(nowSeconds - 11 * 60) });

      expect(validateMercadoPagoSignature({ dataId, requestId, signature: header })).toBe(false);
    });

    it("rejeita ts muito no futuro", () => {
      const { header } = signWebhook({ dataId, requestId, ts: String(nowSeconds + 11 * 60) });

      expect(validateMercadoPagoSignature({ dataId, requestId, signature: header })).toBe(false);
    });

    it("aceita ts em milissegundos", () => {
      const { header } = signWebhook({ dataId, requestId, ts: String(now.getTime()) });

      expect(validateMercadoPagoSignature({ dataId, requestId, signature: header })).toBe(true);
    });

    it.each(["-1700000000", "1.7e9", "abc", "99999999999999999999"])(
      "rejeita ts nao numerico ou fora do intervalo seguro (%s)",
      (ts) => {
        const { header } = signWebhook({ dataId, requestId, ts });

        expect(validateMercadoPagoSignature({ dataId, requestId, signature: header })).toBe(false);
      },
    );
  });
});
