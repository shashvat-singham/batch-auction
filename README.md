<div align="center">
<!-- hero -->

# Batch Auction

**One clearing price for the whole block, and an on-chain settlement that never sorts the book.**

[![Live demo](https://img.shields.io/badge/Live%20demo-batch--auction.vercel.app-2ea44f?style=for-the-badge&logo=vercel&logoColor=white)](https://batch-auction.vercel.app)

![Next.js](https://img.shields.io/badge/Next.js-000000?logo=nextdotjs&logoColor=white) ![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![Solidity](https://img.shields.io/badge/Solidity-363636?logo=solidity&logoColor=white) ![viem](https://img.shields.io/badge/viem-1E1E20) ![Foundry](https://img.shields.io/badge/Foundry-1F1F1F) ![Vitest](https://img.shields.io/badge/Vitest-6E9F18?logo=vitest&logoColor=white) ![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)

<a href="https://batch-auction.vercel.app"><img src="docs/demo/demo.gif" alt="Batch Auction in action" width="880"></a>

<sub>Recorded on the live site · <a href="docs/demo/demo.mp4">full-quality video (MP4)</a></sub>

<!-- /hero -->
</div>

bytecode* and the page runs the compiled contract in an EVM inside the request and reports the gas the
interpreter actually charged.

---

## The problem

A continuous market fills whoever arrives first, at whatever price they named. That makes the *right
to be first* worth money, and someone will pay a block builder for it. Every sandwich, every
back-run, every priority-gas auction is that right being sold.

A batch auction removes it. Bids are collected for a window and every one of them settles at a single
clearing price, so where a bid sits inside the block changes nothing about what it pays.

The reason this design is rare **on-chain** is settlement cost. Finding the clearing price means
sorting the book — O(n log n), unbounded in gas, and a denial-of-service surface the moment the book
gets large. So most implementations move settlement off-chain to a solver and ask you to trust it.

## What this does instead

The solver still finds the price. The contract only **verifies** it.

Write `D(t)` for the quantity bid at or above tick `t`. Raising the price can only lose bids, so `D`
is non-increasing. The clearing tick is the highest price the book still covers, and exactly two
facts pin it down:

```
D(t)   >= supply     this tick is covered — or the book never covered the supply
                     at all, in which case the seller's reserve clears it
D(t+1) <  supply     and nothing above it is, so this is the highest that works
```

Both are prefix sums over the price grid. A [Fenwick tree](src/FenwickTree.sol) answers a prefix sum
in O(log n) with one `SLOAD` per set bit, so `settle()` costs the same whether ten bids arrived or ten
thousand — measured on a real EVM in the test suite:

```
settle gas —  4 bids: 77,238
settle gas — 40 bids: 77,238
```

Because `D` is monotone, exactly one tick satisfies both conditions. Verification is therefore not a
weaker form of computing the answer — it is the same answer, reached for a fraction of the gas. A
wrong proposal fails one of the two checks, so **the solver is untrusted and settlement is
permissionless**: anyone may call `settle()`, and only the true clearing tick is accepted.

## The rules

| | |
|---|---|
| **Price grid** | tick `t` means `t × tickSize` quote per WAD of base. The seller sets `tickSize`, a `reserveTick` and a `maxTick`. |
| **Bidding** | a bid is a limit price and a size, escrowed at the full limit cost up front. |
| **Above the clearing tick** | fills in full, at the clearing price — never at the price it bid. |
| **At the clearing tick** | shares whatever supply the fills above left behind, pro rata by size. |
| **Below** | does not fill; the escrow comes back whole. |
| **Escrow** | the clearing price is at or below a bid's own limit and its fill at or below its own size, so the escrow always covers the bill. Settlement can never discover a shortfall. |
| **Rounding** | escrow and payment use the same round-up, so a rounding step can never leave a bid a wei short. |

## What is actually proved

Run `forge test` and `npm test`.

| Property | How it is held down |
|---|---|
| The verifier finds the right price | a fuzz test builds a random book, walks the entire grid the slow way, and demands the tree agree |
| No other price can settle | the same fuzzer proposes random *wrong* ticks and requires every one to revert |
| Money is conserved | an invariant run drives bids, settlement, claims and withdrawals in random order across **128,000 calls** and re-weighs both token balances after every one |
| Nobody pays above their limit | checked per bid on every fuzz run, alongside full fills above the clearing tick and none below it |
| Settlement is flat in book size | 4 bids against 40, measured on a real EVM, gap held under 10,000 gas |
| The website is not lying | the TypeScript engine driving the charts is replayed against the compiled bytecode and held to **wei-exact** agreement on every fill and refund |

That last one is the same discipline the contract's own arithmetic gets: two independent
implementations of one set of rules, held to exact agreement rather than to a screenshot.

## Not claimed

- **Bids are not sealed.** A batch removes the value of being *first*, not the value of *seeing* the
  book — the window is public while it is open, so a late bidder can price against what is already
  there. Commit–reveal would close that, at the cost of a second transaction per bid and a griefing
  surface when reveals are withheld. It is not implemented, and pretending otherwise would leave out
  the interesting part of the design.
- **Pro-rata flooring leaves dust.** At most one wei of base per bid resting on the marginal tick
  stays in the contract forever. The alternative — letting the seller sweep it — would create a path
  where the seller can move base that an unclaimed bidder is still owed. The dust stays.
- **No audit.** Fuzzed and invariant-tested, not audited.

## Layout

```
src/BatchAuction.sol        the auction: bidding, verified settlement, claims
src/FenwickTree.sol         prefix sums in a storage mapping, O(log n)
test/                       units, fuzz, and a handler-driven invariant suite
engine/clearing.ts          the same rules in TypeScript, for the interface
engine/evm-sandbox.ts       loads the compiled bytecode into an in-process EVM
engine/clearing.test.ts     holds the two implementations to wei-exact agreement
app/, components/           the Next.js page and its interactive parts
```

## Running it

```bash
forge test -vv          # solidity: units, fuzz, invariants
npm run artifacts       # lift abi + bytecode out of out/ for the web app
npm test                # the typescript engine against the compiled contract, on a real EVM
npm run dev             # the page, at localhost:3000
```

Foundry is needed for the contracts; the web app needs only Node. `artifacts/index.json` is committed,
so the site builds — and the EVM demo runs — with no Solidity toolchain present.

## License

MIT.

## Tech stack

Next.js · React · TypeScript · Solidity · viem · Foundry · Vitest · Vercel

## Deployment

Deployed on Vercel from this repository: every push to the production branch ships automatically, and pushes that only touch this README or `docs/demo/` are skipped.
