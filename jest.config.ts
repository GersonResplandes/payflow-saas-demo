import type { Config } from "jest";
import nextJest from "next/jest.js";

const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  testEnvironment: "node",
  roots: ["<rootDir>/tests"],
  setupFiles: ["<rootDir>/tests/setup-env.ts"],
  clearMocks: true,
  restoreMocks: true,
  moduleNameMapper: {
    // O client gerado pelo Prisma 7 usa import.meta (ESM). Nos testes o banco
    // e mockado, entao so precisamos dos enums, que sao objetos puros.
    "^@/generated/prisma/client$": "<rootDir>/src/generated/prisma/enums.ts",
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  collectCoverageFrom: ["src/lib/**/*.ts", "src/app/api/**/*.ts", "!src/generated/**"],
};

// jose e publicado apenas como ESM; precisa passar pelo transform do SWC.
const esmPackages = ["jose"];

export default async function jestConfig() {
  const nextConfig = await createJestConfig(config)();

  return {
    ...nextConfig,
    transformIgnorePatterns: [
      `/node_modules/(?!(${esmPackages.join("|")})/)`,
      ...(nextConfig.transformIgnorePatterns ?? []).filter(
        (pattern) => !pattern.startsWith("/node_modules/"),
      ),
    ],
  };
}
