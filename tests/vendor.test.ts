// The paywall against a fake RPC connection.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, type Connection } from "@solana/web3.js";
import { PROGRAM_ID, SCHEME, encodeHeader, paywall, type Res } from "@payguard/sdk";

async function call(getAccount: () => unknown, header?: string) {
  const connection = { commitment: "confirmed", getAccountInfoAndContext: async () => ({ context: { slot: 1 }, value: getAccount() }), getAccountInfo: async () => getAccount() } as unknown as Connection;
  const out = { status: 0, body: undefined as any };
  const res: Res = {
    status: (c) => ((out.status = c), res),
    setHeader: () => {},
    json: (b) => (out.body = b),
    send: (b) => (out.body = b),
  };
  let ran = false;
  const handler = paywall(
    { connection, authority: Keypair.generate(), name: "Vendor", description: "", price: 0.05, decimals: 6, mint: Keypair.generate().publicKey },
    async () => ((ran = true), { price: 1 }),
  );
  await handler({ headers: header ? { "x-payment": header } : {}, url: "/prices" }, res);
  return { ...out, ran };
}
const proof = (escrow = Keypair.generate().publicKey.toBase58()) =>
  encodeHeader({ x402Version: 1, scheme: SCHEME, network: "solana-devnet", payload: { escrow, signature: "s", nonce: "ab".repeat(16) } });

test("no payment gets an invoice", async () => {
  const r = await call(() => null);
  assert.equal(r.status, 402);
  assert.equal(r.body.accepts[0].maxAmountRequired, "50000");
  assert.equal(r.ran, false);
});

test("a payment that points at another kind of account is refused with 402", async () => {
  const r = await call(() => ({ data: Buffer.alloc(200, 7), owner: PROGRAM_ID, lamports: 1, executable: false }), proof());
  assert.equal(r.status, 402);
  assert.equal(r.body.error, "not an escrow");
  assert.equal(r.ran, false);
});

test("an RPC failure answers 503 and keeps the escrow usable", async () => {
  const r = await call(() => {
    throw new Error("429 Too Many Requests");
  }, proof());
  assert.equal(r.status, 503);
  assert.equal(r.ran, false);
});

test("unreadable payment headers are refused", async () => {
  assert.equal((await call(() => null, "%%%")).status, 402);
  assert.equal((await call(() => null, encodeHeader({ scheme: SCHEME }))).status, 402);
  assert.equal((await call(() => null, proof("not-a-key"))).status, 402);
});
