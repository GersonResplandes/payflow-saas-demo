import { SignJWT } from "jose";

import { getSessionPayload, SESSION_COOKIE } from "@/lib/auth";

import { createCookieStore } from "../helpers/cookies";

const cookieStore = createCookieStore();

jest.mock("next/headers", () => ({
  cookies: jest.fn(async () => cookieStore),
}));

jest.mock("@/lib/prisma", () => ({ prisma: {} }));

function sign(secret: string, expiresIn = "1h") {
  return new SignJWT({ email: "pessoa@example.com" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("user-1")
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(secret));
}

function setToken(value: string) {
  cookieStore.store.set(SESSION_COOKIE, { name: SESSION_COOKIE, value });
}

beforeEach(() => cookieStore.store.clear());

describe("getSessionPayload", () => {
  it("retorna a sessao de um token valido", async () => {
    setToken(await sign(process.env.SESSION_SECRET!));

    await expect(getSessionPayload()).resolves.toEqual({
      sub: "user-1",
      email: "pessoa@example.com",
    });
  });

  it("retorna null sem cookie", async () => {
    await expect(getSessionPayload()).resolves.toBeNull();
  });

  it("retorna null para token assinado com outro segredo", async () => {
    setToken(await sign("outro-segredo-com-pelo-menos-32-caracteres!!"));

    await expect(getSessionPayload()).resolves.toBeNull();
  });

  it("retorna null para token expirado", async () => {
    setToken(await sign(process.env.SESSION_SECRET!, "-1s"));

    await expect(getSessionPayload()).resolves.toBeNull();
  });

  it("retorna null para token malformado", async () => {
    setToken("nao.e.jwt");

    await expect(getSessionPayload()).resolves.toBeNull();
  });
});
