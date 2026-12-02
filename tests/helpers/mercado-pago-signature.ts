import { createHmac } from "node:crypto";

export const WEBHOOK_SECRET = "test-webhook-secret";

export function signWebhook(input: {
  dataId: string;
  requestId: string;
  ts?: string;
  secret?: string;
}) {
  const ts = input.ts ?? Math.floor(Date.now() / 1000).toString();
  const manifest = `id:${input.dataId};request-id:${input.requestId};ts:${ts};`;
  const v1 = createHmac("sha256", input.secret ?? WEBHOOK_SECRET)
    .update(manifest)
    .digest("hex");

  return { ts, v1, header: `ts=${ts},v1=${v1}` };
}
