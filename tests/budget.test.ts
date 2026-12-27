import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, type Connection } from "@solana/web3.js";
import { BN, PayGuardAgent, type PayGuardProgram } from "@payguard/sdk";

const units = (n: number) => new BN(n * 1_000_000);
async function budget(ageSeconds: number, { spent = 2, limit = 2 } = {}) {
  const vendor = Keypair.generate().publicKey;
  const policy = {
    perTxCap: units(0.5), dailyLimit: units(limit), spentToday: units(spent), dayStart: new BN(Math.floor(Date.now() / 1000) - ageSeconds), paused: false,
    rules: [{ vendor, dailyCap: units(1), spentToday: units(1) }],
  };
  const vault = { paused: false, locked: new BN(0), tokenAccount: vendor };
  const connection = { getTokenAccountBalance: async () => ({ value: { uiAmount: 10 } }) } as unknown as Connection;
  const agent = new PayGuardAgent({ connection, agent: Keypair.generate(), vault: vendor, decimals: 6 });
  const one = (v: unknown) => ({ fetchNullable: async () => v });
  Object.assign(agent, { program: { account: { agentPolicy: one(policy), vault: one(vault), vendor: one({ name: "Vendor" }) } } as unknown as PayGuardProgram });
  return agent.budget();
}

test("today's spending counts", async () => {
  const b = await budget(3600);
  assert.equal(b.spentToday, 2);
  assert.equal(b.leftToday, 0);
  assert.equal(b.vendorBudgets[0].spentToday, 1);
});

test("after 24 hours the budget is full again, as the program sees it", async () => {
  const b = await budget(86_400 + 60);
  assert.equal(b.spentToday, 0);
  assert.equal(b.leftToday, 2);
  assert.equal(b.vendorBudgets[0].spentToday, 0);
});

test("a limit lowered below today's spending leaves nothing, not a negative amount", async () => {
  assert.equal((await budget(3600, { spent: 2, limit: 1 })).leftToday, 0);
});
