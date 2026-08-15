/**
 * The clearing rules, in TypeScript.
 *
 * This is a second implementation of what `BatchAuction.sol` does, written so the
 * interface can price a book instantly on every keystroke without waiting for an EVM.
 * A second implementation is only worth having if it agrees with the first, so
 * `clearing.test.ts` runs random books through the real compiled bytecode and holds
 * the two to wei-exact agreement — every fill, every payment, every refund.
 */

export type Bid = {
  /** Price grid index. The limit price is `tick * tickSize` quote per WAD of base. */
  tick: number;
  /** Base units bid for. */
  qty: bigint;
  /** Free-form label so the UI can follow a bid through settlement. */
  label?: string;
};

export type AuctionParams = {
  supply: bigint;
  tickSize: bigint;
  reserveTick: number;
  maxTick: number;
};

export type Allocation = {
  bid: Bid;
  index: number;
  filled: bigint;
  escrow: bigint;
  paid: bigint;
  refund: bigint;
};

export type Clearing = {
  clearingTick: number;
  clearingPrice: bigint;
  allocations: Allocation[];
  sold: bigint;
  unsold: bigint;
  proceeds: bigint;
  /** True when the book never covered the supply, so the reserve set the price. */
  undersubscribed: boolean;
};

export const WAD = 10n ** 18n;

/** Quote cost of `qty` base at `tick`, rounded up — the contract rounds the same way. */
export function costOf(qty: bigint, tick: number, tickSize: bigint): bigint {
  const numerator = qty * BigInt(tick) * tickSize;
  return (numerator + WAD - 1n) / WAD;
}

/** Quantity bid at or above `tick`. */
export function demandAtOrAbove(bids: Bid[], tick: number): bigint {
  let total = 0n;
  for (const b of bids) if (b.tick >= tick) total += b.qty;
  return total;
}

/**
 * The highest tick whose demand still covers the supply.
 *
 * Demand only steps down as the price rises, and it can only step where a bid sits,
 * so the answer is always one of the bid ticks — walking them from the top and
 * stopping the moment the running total covers the supply finds it. On-chain the
 * same tick is found by descending the Fenwick tree in O(log n); here there is no
 * gas to save, so the honest sort is clearer.
 */
export function clearingTickOf(bids: Bid[], params: AuctionParams): number {
  const ticks = [...new Set(bids.map(b => b.tick))].sort((a, b) => b - a);
  let cumulative = 0n;
  for (const tick of ticks) {
    cumulative += demandAtTick(bids, tick);
    if (cumulative >= params.supply) return Math.max(tick, params.reserveTick);
  }
  return params.reserveTick;
}

function demandAtTick(bids: Bid[], tick: number): bigint {
  let total = 0n;
  for (const b of bids) if (b.tick === tick) total += b.qty;
  return total;
}

/** Settle a book: one price for everyone, pro rata at the margin. */
export function clear(bids: Bid[], params: AuctionParams): Clearing {
  const clearingTick = clearingTickOf(bids, params);
  const clearingPrice = BigInt(clearingTick) * params.tickSize;

  const above = demandAtOrAbove(bids, clearingTick + 1);
  const marginal = params.supply > above ? params.supply - above : 0n;
  const atTick = demandAtTick(bids, clearingTick);

  let sold = 0n;
  let proceeds = 0n;
  const allocations = bids.map((bid, index) => {
    let filled = 0n;
    if (bid.tick > clearingTick) {
      filled = bid.qty;
    } else if (bid.tick === clearingTick && atTick > 0n) {
      const share = (bid.qty * marginal) / atTick;
      filled = share > bid.qty ? bid.qty : share;
    }
    const escrow = costOf(bid.qty, bid.tick, params.tickSize);
    const paid = costOf(filled, clearingTick, params.tickSize);
    sold += filled;
    proceeds += paid;
    return {bid, index, filled, escrow, paid, refund: escrow - paid};
  });

  return {
    clearingTick,
    clearingPrice,
    allocations,
    sold,
    unsold: params.supply - sold,
    proceeds,
    undersubscribed: demandAtOrAbove(bids, params.reserveTick) < params.supply
  };
}

/**
 * What the same book would do in a market that fills in arrival order instead.
 *
 * Kept beside the real settlement for one reason: it is the control. Reorder the bids
 * and this changes — earlier bids eat the supply and pay their own limit price, which
 * is exactly the advantage a searcher pays to buy. Reorder the bids and `clear()`
 * returns the identical result, because a batch has no first place to sell.
 */
export function fillSequentially(bids: Bid[], params: AuctionParams): Allocation[] {
  let remaining = params.supply;
  return bids.map((bid, index) => {
    const filled = bid.qty < remaining ? bid.qty : remaining;
    remaining -= filled;
    const escrow = costOf(bid.qty, bid.tick, params.tickSize);
    const paid = costOf(filled, bid.tick, params.tickSize);
    return {bid, index, filled, escrow, paid, refund: escrow - paid};
  });
}

/** Average price actually paid across an allocation set, as a WAD. */
export function averagePrice(allocations: Allocation[]): bigint {
  const filled = allocations.reduce((sum, a) => sum + a.filled, 0n);
  if (filled === 0n) return 0n;
  const paid = allocations.reduce((sum, a) => sum + a.paid, 0n);
  return (paid * WAD) / filled;
}

/** The cumulative demand curve, for drawing: one point per distinct tick, high to low. */
export function demandCurve(bids: Bid[]): {tick: number; cumulative: bigint}[] {
  const ticks = [...new Set(bids.map(b => b.tick))].sort((a, b) => b - a);
  let cumulative = 0n;
  return ticks.map(tick => {
    cumulative += demandAtTick(bids, tick);
    return {tick, cumulative};
  });
}
