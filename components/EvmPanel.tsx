"use client";

import {useState} from "react";
import type {AuctionParams, Bid, Clearing} from "../engine/clearing";
import {fmtGas, fmtWad} from "../engine/format";

type Response = {
  clearingTick: number;
  allocations: {index: number; filled: string; refund: string}[];
  sellerBase: string;
  sellerQuote: string;
  gas: Record<string, string>;
  bytecodeBytes: number;
  elapsedMs: number;
};

const GAS_ROWS: [string, string, string][] = [
  ["deployAuction", "Deploy the auction", "constructor plus the runtime it leaves behind"],
  ["fund", "Seller escrows the supply", "one transfer and the window opens"],
  ["firstBid", "First bid", "every node on its Fenwick path is written cold"],
  ["laterBidAverage", "Later bids, average", "most of the path is already warm"],
  ["settle", "Settle the whole batch", "two prefix queries — flat in the number of bids"],
  ["claim", "Claim, average", "fill and refund, paid out per bidder"]
];

/**
 * The settlement, run for real.
 *
 * Everything above this panel is the TypeScript engine, which is fast and therefore
 * suspect. This button ships the same book to a serverless function that loads the
 * compiled `BatchAuction` bytecode into an in-process EVM and plays the auction out
 * against it — fund, bid, settle, claim — then hands back the gas the interpreter
 * charged and the numbers it read out of contract storage. If the page and the chain
 * ever disagree, the badge says so instead of hiding it.
 */
export default function EvmPanel({
  params,
  bids,
  clearing
}: {
  params: AuctionParams;
  bids: Bid[];
  clearing: Clearing;
}) {
  const [state, setState] = useState<"idle" | "running" | "done" | "error">("idle");
  const [result, setResult] = useState<Response | null>(null);
  const [error, setError] = useState<string>("");

  const run = async () => {
    setState("running");
    setError("");
    try {
      const response = await fetch("/api/evm", {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({
          supply: params.supply.toString(),
          tickSize: params.tickSize.toString(),
          reserveTick: params.reserveTick,
          maxTick: params.maxTick,
          bids: bids.map(b => ({tick: b.tick, qty: b.qty.toString()}))
        })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "the sandbox refused the book");
      setResult(body);
      setState("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("error");
    }
  };

  const mismatches =
    result === null
      ? []
      : clearing.allocations.filter(allocation => {
          const onchain = result.allocations[allocation.index];
          return (
            !onchain ||
            BigInt(onchain.filled) !== allocation.filled ||
            BigInt(onchain.refund) !== allocation.refund
          );
        });

  const agrees = result !== null && mismatches.length === 0 && result.clearingTick === clearing.clearingTick;

  return (
    <div className="panel">
      <div className="panel-head">
        <span className="panel-title">Run it on a real EVM</span>
        <button className="primary" onClick={run} disabled={state === "running" || bids.length === 0}>
          {state === "running" ? (
            <>
              <span className="spinner" />
              executing
            </>
          ) : (
            "Execute the bytecode"
          )}
        </button>
      </div>
      <div className="panel-body">
        <p className="note" style={{marginTop: 0}}>
          No testnet, no faucet, no wallet, no deployed address. The compiled contract is loaded into an
          EVM inside the request and the whole auction is played out against it — the gas below is what
          the interpreter charged, and the fills come back out of contract storage.
        </p>

        {state === "error" && (
          <p className="note" style={{color: "var(--danger)"}}>
            {error}
          </p>
        )}

        {result && (
          <div className="fade-in">
            <div style={{display: "flex", gap: 10, alignItems: "center", margin: "14px 0 16px", flexWrap: "wrap"}}>
              <span className={`pill ${agrees ? "good" : "warn"}`}>
                {agrees ? "on-chain result matches this page exactly" : `${mismatches.length} allocations differ`}
              </span>
              <span className="note">
                {result.bytecodeBytes.toLocaleString()} bytes of runtime · executed in {result.elapsedMs} ms
              </span>
            </div>

            <table>
              <thead>
                <tr>
                  <th>Step</th>
                  <th>Gas</th>
                  <th style={{textAlign: "left", paddingLeft: 18}}>What it pays for</th>
                </tr>
              </thead>
              <tbody>
                {GAS_ROWS.map(([key, label, why]) => (
                  <tr key={key}>
                    <td>{label}</td>
                    <td>{fmtGas(BigInt(result.gas[key] ?? "0"))}</td>
                    <td style={{textAlign: "left", paddingLeft: 18, color: "var(--dim)"}}>{why}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <p className="note" style={{marginBottom: 0}}>
              Execution gas only — the 21,000 a transaction pays before it starts, and the calldata it
              carries, are the same for any contract and are left out. Settlement is the row to watch:
              add thirty more bids above and it barely moves.
            </p>

            <div className="row" style={{marginTop: 14, gap: 18}}>
              <span className="note">
                seller received{" "}
                <strong style={{color: "var(--text)"}}>{fmtWad(BigInt(result.sellerQuote), 2)}</strong> quote
              </span>
              <span className="note">
                unsold base returned{" "}
                <strong style={{color: "var(--text)"}}>{fmtWad(BigInt(result.sellerBase), 2)}</strong>
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
