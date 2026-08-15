import {describe, expect, it} from "vitest";
import {clear, costOf, fillSequentially, type AuctionParams, type Bid} from "./clearing";
import {runAuctionOnEvm} from "./evm-sandbox";

const PARAMS: AuctionParams = {
  supply: 1_000n * 10n ** 18n,
  tickSize: 10n ** 16n, // 0.01 quote per whole base
  reserveTick: 50,
  maxTick: 4096
};

/** Seeded so a failure is reproducible rather than a story about last Tuesday. */
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomBook(seed: number, count: number): Bid[] {
  const rand = mulberry32(seed);
  return Array.from({length: count}, (_, i) => ({
    tick: PARAMS.reserveTick + Math.floor(rand() * 400),
    qty: BigInt(Math.max(1, Math.floor(rand() * 500))) * 10n ** 18n,
    label: `bid-${i}`
  }));
}

describe("cost arithmetic", () => {
  it("rounds the bill up, never down", () => {
    // One wei of base at a price of 0.01 costs a fraction of a wei of quote; the
    // contract charges the whole wei rather than handing out free dust.
    expect(costOf(1n, 1, 10n ** 16n)).toBe(1n);
    expect(costOf(10n ** 18n, 1, 10n ** 16n)).toBe(10n ** 16n);
  });

  it("escrow always covers the bill, because both use the same rounding", () => {
    const bids: Bid[] = [{tick: 200, qty: 7n * 10n ** 17n}];
    const {allocations} = clear(bids, PARAMS);
    expect(allocations[0].paid).toBeLessThanOrEqual(allocations[0].escrow);
    expect(allocations[0].refund).toBe(allocations[0].escrow - allocations[0].paid);
  });
});

describe("the batch has no first place to sell", () => {
  const bids = randomBook(7, 6);

  it("settles a reordered book identically", () => {
    const forwards = clear(bids, PARAMS);
    const backwards = clear([...bids].reverse(), PARAMS);

    expect(backwards.clearingTick).toBe(forwards.clearingTick);
    for (const allocation of forwards.allocations) {
      const same = backwards.allocations.find(a => a.bid.label === allocation.bid.label);
      expect(same?.filled).toBe(allocation.filled);
      expect(same?.paid).toBe(allocation.paid);
    }
  });

  it("but a market that fills in arrival order does not", () => {
    const forwards = fillSequentially(bids, PARAMS);
    const backwards = fillSequentially([...bids].reverse(), PARAMS);
    const filledFor = (list: ReturnType<typeof fillSequentially>, label: string) =>
      list.find(a => a.bid.label === label)?.filled;

    const changed = bids.some(b => filledFor(forwards, b.label!) !== filledFor(backwards, b.label!));
    expect(changed).toBe(true);
  });
});

describe("the interface agrees with the contract", () => {
  // Every case runs the compiled BatchAuction bytecode in an in-process EVM and holds
  // the TypeScript engine to the storage the contract actually wrote. If the two ever
  // part company by a single wei, the page is lying about what settlement will do.
  const cases = [
    {name: "oversubscribed, marginal tick shared", seed: 1, count: 6},
    {name: "undersubscribed, clears at the reserve", seed: 2, count: 2},
    {name: "a crowded book", seed: 3, count: 12},
    {name: "one whale", seed: 4, count: 3},
    {name: "wide spread of limits", seed: 5, count: 8}
  ];

  for (const {name, seed, count} of cases) {
    it(
      name,
      async () => {
        const bids = randomBook(seed, count);
        const local = clear(bids, PARAMS);
        const onchain = await runAuctionOnEvm(PARAMS, bids);

        expect(onchain.clearingTick).toBe(local.clearingTick);
        for (const allocation of local.allocations) {
          const actual = onchain.allocations[allocation.index];
          expect(actual.filled).toBe(allocation.filled);
          expect(actual.refund).toBe(allocation.refund);
        }
        expect(onchain.sellerQuote).toBe(local.proceeds);
        expect(onchain.sellerBase).toBe(local.unsold);
      },
      60_000
    );
  }

  it(
    "settlement gas does not grow with the size of the book",
    async () => {
      // Both books are oversubscribed on purpose. An auction that leaves supply unsold
      // writes one extra non-zero slot at settlement, and that 22k SSTORE would drown
      // out the thing being measured, which is whether the book's size costs anything.
      const spread = (count: number, qty: bigint): Bid[] =>
        Array.from({length: count}, (_, i) => ({tick: 60 + ((i * 37) % 300), qty}));

      const thin = await runAuctionOnEvm(PARAMS, spread(4, 400n * 10n ** 18n));
      const fat = await runAuctionOnEvm(PARAMS, spread(40, 40n * 10n ** 18n));
      const gap =
        thin.gas.settle > fat.gas.settle ? thin.gas.settle - fat.gas.settle : fat.gas.settle - thin.gas.settle;

      console.log(`settle gas — 4 bids: ${thin.gas.settle}, 40 bids: ${fat.gas.settle}`);
      expect(Number(gap)).toBeLessThan(10_000);
    },
    120_000
  );
});
