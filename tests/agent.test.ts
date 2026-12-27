// PayGuardAgent.fetch against a local vendor and a fake chain: no RPC, no keys.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { Keypair, type Connection } from "@solana/web3.js";
import { BN, PayGuardAgent, SCHEME, jsonValidator, sha256, type EscrowState, type PayGuardProgram, type TxResult } from "@payguard/sdk";

const vendorPda = Keypair.generate().publicKey;
const good = JSON.stringify({ price: 1 });
type Handler = (req: IncomingMessage, res: ServerResponse) => unknown;

/** The escrow as the chain sees it. `null` means settled and closed. */
let escrow: EscrowState | null = null;
let log: string[] = [];
let paidHandler: Handler;
let offer: Record<string, unknown>;
let seen: IncomingMessage["headers"][] = [];

const ok: TxResult = { ok: true, signature: "sig" };
const deliver = async (body: string) => {
  escrow!.status = { delivered: {} };
  escrow!.receiptHash = Array.from(await sha256(body));
};

class TestAgent extends PayGuardAgent {
  openResult: TxResult = ok;
  refundResult: TxResult = ok;
  constructor(responseTimeoutMs = 300) {
    super({ connection: {} as Connection, agent: Keypair.generate(), vault: Keypair.generate().publicKey, decimals: 6, responseTimeoutMs });
    const program = { account: { escrow: { fetchNullable: async () => escrow } } };
    Object.assign(this, { program: program as unknown as PayGuardProgram });
  }
  override async openEscrow() {
    log.push("open");
    // The receipt deadline passed long ago, so tests never wait for it.
    if (this.openResult.ok) escrow = { status: { locked: {} }, deadline: new BN(0), receiptHash: [] } as unknown as EscrowState;
    return { ...this.openResult, escrow: Keypair.generate().publicKey };
  }
  override async accept() {
    log.push("accept");
    escrow = null;
    return ok;
  }
  override async dispute() {
    log.push("dispute");
    escrow = null;
    return ok;
  }
  override async refundExpired() {
    log.push("refund");
    if (this.refundResult.ok) escrow = null;
    return this.refundResult;
  }
}

let server: Server;
let url = "";
before(async () => {
  server = createServer((req, res) => {
    seen.push(req.headers);
    if (req.headers["x-payment"]) return void paidHandler(req, res);
    res.writeHead(402, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ x402Version: 1, error: "pay", accepts: [offer] }));
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  escrow = null;
  log = [];
  seen = [];
  offer = { scheme: SCHEME, network: "solana-devnet", maxAmountRequired: "50000", payTo: vendorPda.toBase58(), extra: { nonce: "ab".repeat(16), vendorName: "Vendor" } };
  paidHandler = async (_req, res) => {
    await deliver(good);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(good);
  };
});

test("a good delivery is accepted", async () => {
  const r = await new TestAgent().fetch(url);
  assert.equal(r.payment?.outcome, "accepted");
  assert.equal(r.body, good);
  assert.deepEqual(log, ["open", "accept"]);
});

test("a vendor that never answers is refunded", async () => {
  paidHandler = () => {};
  const r = await new TestAgent().fetch(url);
  assert.equal(r.payment?.outcome, "refunded");
  assert.deepEqual(log, ["open", "refund"]);
});

test("a receipt without a response is disputed, not reported as refunded", async () => {
  paidHandler = () => deliver(good); // receipt on-chain, then silence
  const r = await new TestAgent().fetch(url);
  assert.equal(r.payment?.outcome, "disputed");
  assert.deepEqual(log, ["open", "dispute"]);
});

test("a receipt followed by an HTTP error is disputed", async () => {
  paidHandler = async (_req, res) => {
    await deliver(good);
    res.writeHead(500).end("boom");
  };
  const r = await new TestAgent().fetch(url);
  assert.equal(r.payment?.outcome, "disputed");
  assert.match(r.payment?.reason ?? "", /HTTP 500/);
});

test("a refund that fails is not reported as refunded", async () => {
  paidHandler = () => {};
  const agent = new TestAgent();
  agent.refundResult = { ok: false, code: "SendFailed", message: "blockhash not found" };
  const r = await agent.fetch(url);
  assert.equal(r.payment?.outcome, "failed");
  assert.equal(r.payment?.code, "SendFailed");
});

test("a refund that lost the race against the crank counts as refunded", async () => {
  paidHandler = () => {};
  const agent = new TestAgent();
  agent.refundExpired = async () => {
    escrow = null; // the crank settled it first
    return { ok: false, code: "AccountNotInitialized", message: "escrow closed" };
  };
  assert.equal((await agent.fetch(url)).payment?.outcome, "refunded");
});

for (const [name, headers] of [
  ["a Headers object", new Headers({ Authorization: "Bearer key" })],
  ["an array", [["Authorization", "Bearer key"]] as [string, string][]],
  ["an object", { Authorization: "Bearer key" }],
] as const) {
  test(`headers given as ${name} are kept on the paid request`, async () => {
    await new TestAgent().fetch(url, { headers: headers as HeadersInit });
    assert.deepEqual(seen.map((h) => h.authorization), ["Bearer key", "Bearer key"]);
    assert.ok(seen[1]["x-payment"]);
  });
}

for (const [name, change] of [
  ["no vendor", { payTo: undefined }],
  ["a bad vendor address", { payTo: "not-a-key" }],
  ["a text amount", { maxAmountRequired: "lots" }],
  ["a negative amount", { maxAmountRequired: "-5" }],
  ["a fractional amount", { maxAmountRequired: "0.5" }],
  ["an amount over 64 bits", { maxAmountRequired: "99999999999999999999" }],
  ["no extra", { extra: undefined }],
  ["a short nonce", { extra: { nonce: "abcd", vendorName: "Vendor" } }],
] as const) {
  test(`an invoice with ${name} is refused before paying`, async () => {
    Object.assign(offer, change);
    const r = await new TestAgent().fetch(url);
    assert.equal(r.status, 402);
    assert.equal(r.payment?.outcome, "failed");
    assert.equal(r.payment?.code, "InvalidInvoice");
    assert.deepEqual(log, []);
  });
}

test("the default check accepts error: null and refuses real errors", () => {
  assert.equal(jsonValidator('{"error":null,"price":1}', "application/json"), true);
  assert.equal(jsonValidator('{"error":false,"price":1}', "application/json"), true);
  assert.match(String(jsonValidator('{"error":"down"}', "application/json")), /down/);
  assert.notEqual(jsonValidator("<html>", "text/html"), true);
  assert.notEqual(jsonValidator("null", "application/json"), true);
});
