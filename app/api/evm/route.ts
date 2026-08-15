import {NextResponse} from "next/server";
import {runAuctionOnEvm} from "../../../engine/evm-sandbox";
import type {AuctionParams, Bid} from "../../../engine/clearing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** An EVM is cheap but not free, and this endpoint is open to the internet. */
const MAX_BIDS = 60;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({error: "expected a JSON body"}, {status: 400});
  }

  const {supply, tickSize, reserveTick, maxTick, bids} = body as {
    supply?: string;
    tickSize?: string;
    reserveTick?: number;
    maxTick?: number;
    bids?: {tick: number; qty: string}[];
  };

  if (!supply || !tickSize || !reserveTick || !maxTick || !Array.isArray(bids)) {
    return NextResponse.json({error: "missing auction parameters"}, {status: 400});
  }
  if (bids.length === 0) return NextResponse.json({error: "an empty book has nothing to settle"}, {status: 400});
  if (bids.length > MAX_BIDS) {
    return NextResponse.json({error: `at most ${MAX_BIDS} bids per run`}, {status: 400});
  }

  let params: AuctionParams;
  let parsed: Bid[];
  try {
    params = {supply: BigInt(supply), tickSize: BigInt(tickSize), reserveTick, maxTick};
    parsed = bids.map(bid => ({tick: Number(bid.tick), qty: BigInt(bid.qty)}));
  } catch {
    return NextResponse.json({error: "amounts must be integer strings"}, {status: 400});
  }

  if (params.supply <= 0n || parsed.some(b => b.qty <= 0n || b.tick < reserveTick || b.tick > maxTick)) {
    return NextResponse.json({error: "a bid sits outside the price grid"}, {status: 400});
  }

  const started = Date.now();
  try {
    const run = await runAuctionOnEvm(params, parsed);
    return NextResponse.json({
      clearingTick: run.clearingTick,
      clearingPrice: run.clearingPrice.toString(),
      allocations: run.allocations.map(a => ({
        index: a.index,
        filled: a.filled.toString(),
        refund: a.refund.toString()
      })),
      sellerBase: run.sellerBase.toString(),
      sellerQuote: run.sellerQuote.toString(),
      gas: Object.fromEntries(Object.entries(run.gas).map(([key, value]) => [key, value.toString()])),
      bytecodeBytes: run.auctionBytecodeBytes,
      elapsedMs: Date.now() - started
    });
  } catch (error) {
    // A revert here is a real result, not a server fault — say which call refused.
    return NextResponse.json({error: error instanceof Error ? error.message : "the EVM refused the run"}, {status: 422});
  }
}
