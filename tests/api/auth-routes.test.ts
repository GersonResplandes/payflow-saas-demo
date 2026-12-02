import { jwtVerify } from "jose";
import { NextRequest } from "next/server";

import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { POST as register } from "@/app/api/auth/register/route";
import { hashPassword, SESSION_COOKIE } from "@/lib/auth";
import { getFreePlan } from "@/lib/plans";
import { prisma } from "@/lib/prisma";

import { createCookieStore } from "../helpers/cookies";

const cookieStore = createCookieStore();

jest.mock("next/headers", () => ({
  cookies: jest.fn(async () => cookieStore),
}));

jest.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("@/lib/plans", () => ({
  getFreePlan: jest.fn(),
}));

const user = jest.mocked(prisma.user);
const tx = {
  user: { create: jest.fn() },
  subscription: { create: jest.fn() },
};

function jsonRequest(path: string, body: unknown) {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function readSessionToken() {
  const cookie = cookieStore.store.get(SESSION_COOKIE);
  expect(cookie).toBeDefined();

  const { payload } = await jwtVerify(
    cookie!.value,
    new TextEncoder().encode(process.env.SESSION_SECRET),
  );
  return { cookie: cookie!, payload };
}

beforeEach(() => {
  cookieStore.store.clear();
  jest
    .mocked(prisma.$transaction)
    .mockImplementation(((callback: (client: typeof tx) => unknown) => callback(tx)) as never);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("POST /api/auth/register", () => {
  const validInput = {
    name: "Pessoa Teste",
    email: "Pessoa@Example.com",
    password: "senha-forte-123",
  };

  beforeEach(() => {
    user.findUnique.mockResolvedValue(null);
    jest.mocked(getFreePlan).mockResolvedValue({ id: "plan-free" } as never);
    tx.user.create.mockImplementation(async ({ data }) => ({ id: "user-1", ...data }));
  });

  it("cria o usuario com senha em hash, assina o plano Free e abre sessao", async () => {
    const response = await register(jsonRequest("/api/auth/register", validInput));

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ redirectTo: "/dashboard" });

    const createdData = tx.user.create.mock.calls[0][0].data;
    expect(createdData.email).toBe("pessoa@example.com");
    expect(createdData.passwordHash).not.toBe(validInput.password);
    expect(createdData.passwordHash).toMatch(/^\$2[aby]\$12\$/);

    expect(tx.subscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: "user-1", planId: "plan-free", status: "ACTIVE" }),
    });

    const { cookie, payload } = await readSessionToken();
    expect(payload.sub).toBe("user-1");
    expect(payload.email).toBe("pessoa@example.com");
    expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
  });

  it("cria o usuario mesmo sem plano Free cadastrado", async () => {
    jest.mocked(getFreePlan).mockResolvedValue(null);

    const response = await register(jsonRequest("/api/auth/register", validInput));

    expect(response.status).toBe(201);
    expect(tx.subscription.create).not.toHaveBeenCalled();
  });

  it("retorna 409 para email ja cadastrado", async () => {
    user.findUnique.mockResolvedValue({ id: "existing" } as never);

    const response = await register(jsonRequest("/api/auth/register", validInput));

    expect(response.status).toBe(409);
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(cookieStore.set).not.toHaveBeenCalled();
  });

  it.each([
    ["email invalido", { ...validInput, email: "nao-e-email" }],
    ["senha curta", { ...validInput, password: "1234567" }],
    ["senha acima do limite do bcrypt", { ...validInput, password: "a".repeat(73) }],
    ["nome curto", { ...validInput, name: "A" }],
    ["campos ausentes", {}],
  ])("retorna 422 para %s", async (_label, body) => {
    const response = await register(jsonRequest("/api/auth/register", body));

    expect(response.status).toBe(422);
    expect(user.findUnique).not.toHaveBeenCalled();
  });

  it("retorna 500 sem vazar detalhes quando o corpo nao e JSON", async () => {
    const response = await register(jsonRequest("/api/auth/register", "{invalido"));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Nao foi possivel concluir a operacao.",
    });
  });
});

describe("POST /api/auth/login", () => {
  const password = "senha-forte-123";
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashPassword(password);
  });

  beforeEach(() => {
    user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "pessoa@example.com",
      passwordHash,
    } as never);
  });

  it("abre sessao com credenciais validas", async () => {
    const response = await login(
      jsonRequest("/api/auth/login", { email: "PESSOA@example.com", password }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ redirectTo: "/dashboard" });
    expect(user.findUnique).toHaveBeenCalledWith({ where: { email: "pessoa@example.com" } });

    const { payload } = await readSessionToken();
    expect(payload.sub).toBe("user-1");
  });

  it("retorna 401 com senha errada, sem abrir sessao", async () => {
    const response = await login(
      jsonRequest("/api/auth/login", { email: "pessoa@example.com", password: "errada" }),
    );

    expect(response.status).toBe(401);
    expect(cookieStore.set).not.toHaveBeenCalled();
  });

  it("retorna a mesma mensagem para usuario inexistente e senha errada", async () => {
    const wrongPassword = await login(
      jsonRequest("/api/auth/login", { email: "pessoa@example.com", password: "errada" }),
    );
    user.findUnique.mockResolvedValue(null);
    const unknownUser = await login(
      jsonRequest("/api/auth/login", { email: "ninguem@example.com", password }),
    );

    expect(unknownUser.status).toBe(401);
    await expect(unknownUser.json()).resolves.toEqual(await wrongPassword.json());
  });

  it.each([
    ["email invalido", { email: "x", password }],
    ["senha vazia", { email: "pessoa@example.com", password: "" }],
  ])("retorna 422 para %s", async (_label, body) => {
    const response = await login(jsonRequest("/api/auth/login", body));

    expect(response.status).toBe(422);
    expect(user.findUnique).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/logout", () => {
  it("remove o cookie de sessao", async () => {
    cookieStore.store.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: "token" });

    const response = await logout();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ redirectTo: "/" });
    expect(cookieStore.delete).toHaveBeenCalledWith(SESSION_COOKIE);
    expect(cookieStore.store.has(SESSION_COOKIE)).toBe(false);
  });
});
