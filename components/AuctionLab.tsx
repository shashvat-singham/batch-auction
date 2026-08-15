"use client";

import {useMemo, useRef, useState} from "react";
import {clear, fillSequentially, averagePrice, type AuctionParams, type Bid} from "../engine/clearing";
import {colorFor, fmtWad, pct} from "../engine/format";
import DemandChart from "./DemandChart";
import EvmPanel from "./EvmPanel";

const TICK_SIZE = 10n ** 16n; // one tick = 0.01 quote per whole base
const MAX_TICK = 4096;
const BASE = 10n ** 18n;

const PRESETS: Record<string, {label: string; supply: bigint; bids: [number, number][]}> = {
  contested: {
    label: "Contested book",
    supply: 1000n * BASE,
    bids: [
      [145, 300],
      [132, 250],
      [118, 400],
      [104, 350],
      [104, 250],
      [92, 500]
    ]
  },
  whale: {
    label: "One whale at the margin",
    supply: 1000n * BASE,
    bids: [
      [160, 120],
      [140, 180],
      [110, 900],
      [110, 300]
    ]
  },
  thin: {
    label: "Undersubscribed",
    supply: 1000n * BASE,
    bids: [
      [180, 220],
      [130, 160],
      [95, 240]
    ]
  }
};

const makeBids = (rows: [number, number][]): Bid[] =>
  rows.map(([tick, size], i) => ({tick, qty: BigInt(size) * BASE, label: `#${i + 1}`}));

export default function AuctionLab() {
  const [supply, setSupply] = useState<bigint>(PRESETS.contested.supply);
  const [reserveTick, setReserveTick] = useState(60);
  const [bids, setBids] = useState<Bid[]>(makeBids(PRESETS.contested.bids));
  const [shuffleSeed, setShuffleSeed] = useState(0);
  // Labels follow a bid through every panel, so they have to stay unique even after
  // a bid in the middle is deleted — a counter, never the current length.
  const nextLabel = useRef(PRESETS.contested.bids.length + 1);

  const params: AuctionParams = useMemo(
    () => ({supply, tickSize: TICK_SIZE, reserveTick, maxTick: MAX_TICK}),
    [supply, reserveTick]
  );

  const visible = useMemo(() => bids.filter(b => b.tick >= reserveTick), [bids, reserveTick]);
  const clearing = useMemo(() => clear(visible, params), [visible, params]);

  const totalDemand = visible.reduce((sum, b) => sum + b.qty, 0n);
  const coverage = supply === 0n ? 0 : Number((totalDemand * 100n) / supply) / 100;

  const update = (index: number, patch: Partial<Bid>) =>
    setBids(current => current.map((bid, i) => (i === index ? {...bid, ...patch} : bid)));

  const addBid = (tick: number, qty: bigint) =>
    setBids(current => [...current, {tick, qty, label: `#${nextLabel.current++}`}]);

  const randomise = () => {
    const count = 4 + Math.floor(Math.random() * 5);
    nextLabel.current = count + 1;
    setBids(
      Array.from({length: count}, (_, i) => ({
        tick: reserveTick + 10 + Math.floor(Math.random() * 110),
        qty: BigInt(80 + Math.floor(Math.random() * 420)) * BASE,
        label: `#${i + 1}`
      }))
    );
  };

  /* The control experiment: same book, different arrival order. */
  const shuffled = useMemo(() => {
    if (shuffleSeed === 0) return visible;
    const copy = [...visible];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }, [visible, shuffleSeed]);

  const batchAfter = useMemo(() => clear(shuffled, params), [shuffled, params]);
  const arrivalBefore = useMemo(() => fillSequentially(visible, params), [visible, params]);
  const arrivalAfter = useMemo(() => fillSequentially(shuffled, params), [shuffled, params]);

  const filledBy = (list: {bid: Bid; filled: bigint}[], label: string) =>
    list.find(a => a.bid.label === label)?.filled ?? 0n;

  const arrivalMoved = visible.some(
    b => filledBy(arrivalBefore, b.label!) !== filledBy(arrivalAfter, b.label!)
  );

  return (
    <>
      <section>
        <h2>The lab</h2>
        <p className="section-note">
          Set a book and watch it clear. The staircase is demand stacked from the most aggressive bid
          down; the purple line is the supply on offer. Where they cross is the price everybody pays —
          drag it and the price moves, because a seller reaching deeper into a book reaches worse bids.
        </p>

        <div className="lab">
          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">Order book</span>
              <div className="row">
                {Object.entries(PRESETS).map(([key, preset]) => (
                  <button
                    key={key}
                    className="tiny"
                    onClick={() => {
                      setSupply(preset.supply);
                      setBids(makeBids(preset.bids));
                      nextLabel.current = preset.bids.length + 1;
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
                <button className="tiny" onClick={randomise}>
                  Randomise
                </button>
              </div>
            </div>

            <DemandChart
              bids={visible}
              params={params}
              clearing={clearing}
              onSupplyChange={setSupply}
              onAddBid={addBid}
            />

            <div className="stats">
              <div className="stat">
                <div className="stat-label">Clearing price</div>
                <div className="stat-value accent">{fmtWad(clearing.clearingPrice, 2)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Sold</div>
                <div className="stat-value">{fmtWad(clearing.sold, 0)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Unsold</div>
                <div className="stat-value">{fmtWad(clearing.unsold, 0)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Proceeds</div>
                <div className="stat-value">{fmtWad(clearing.proceeds, 0)}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Coverage</div>
                <div className="stat-value">{coverage.toFixed(2)}×</div>
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">Parameters</span>
              <button className="tiny ghost" onClick={() => addBid(reserveTick + 40, supply / 5n)}>
                + bid
              </button>
            </div>
            <div className="panel-body">
              <div className="field">
                <div className="field-label">
                  <span>Supply on offer</span>
                  <span className="field-value">{fmtWad(supply, 0)} BASE</span>
                </div>
                <input
                  type="range"
                  min={100}
                  max={3000}
                  step={25}
                  value={Number(supply / BASE)}
                  onChange={e => setSupply(BigInt(e.target.value) * BASE)}
                />
              </div>

              <div className="field">
                <div className="field-label">
                  <span>Reserve price</span>
                  <span className="field-value">{fmtWad(BigInt(reserveTick) * TICK_SIZE, 2)}</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={220}
                  step={1}
                  value={reserveTick}
                  onChange={e => setReserveTick(Number(e.target.value))}
                />
                {bids.length !== visible.length && (
                  <div className="note" style={{marginTop: 6}}>
                    {bids.length - visible.length} bid(s) now below the reserve and out of the auction.
                  </div>
                )}
              </div>

              <div className="panel-title" style={{margin: "18px 0 10px"}}>
                Bids
              </div>
              {visible.length === 0 && <p className="note">An empty book clears at the reserve.</p>}
              {bids.map((bid, index) =>
                bid.tick < reserveTick ? null : (
                  <div key={index} className="row" style={{marginBottom: 8, alignItems: "center", gap: 6}}>
                    <span className="swatch" style={{background: colorFor(index)}} />
                    <input
                      type="number"
                      style={{width: 74}}
                      value={(bid.tick / 100).toFixed(2)}
                      step={0.01}
                      min={reserveTick / 100}
                      onChange={e =>
                        update(index, {
                          tick: Math.max(reserveTick, Math.round(Number(e.target.value) * 100) || reserveTick)
                        })
                      }
                    />
                    <input
                      type="number"
                      style={{width: 84}}
                      value={Number(bid.qty / BASE)}
                      step={10}
                      min={1}
                      onChange={e =>
                        update(index, {qty: BigInt(Math.max(1, Math.round(Number(e.target.value)))) * BASE})
                      }
                    />
                    <button
                      className="tiny ghost"
                      onClick={() => setBids(current => current.filter((_, i) => i !== index))}
                      aria-label="remove bid"
                    >
                      ×
                    </button>
                  </div>
                )
              )}
            </div>
          </div>
        </div>

        <div className="panel" style={{marginTop: 16}}>
          <div className="panel-head">
            <span className="panel-title">Settlement</span>
            <span className="note">
              {clearing.undersubscribed
                ? "the book never covered the supply, so the reserve set the price"
                : `${visible.filter(b => b.tick > clearing.clearingTick).length} bids clear in full, ${visible.filter(b => b.tick === clearing.clearingTick).length} share the margin`}
            </span>
          </div>
          <div className="panel-body" style={{paddingTop: 6}}>
            <table>
              <thead>
                <tr>
                  <th>Bid</th>
                  <th>Limit</th>
                  <th>Size</th>
                  <th>Filled</th>
                  <th>Fill rate</th>
                  <th>Paid</th>
                  <th>Refunded</th>
                </tr>
              </thead>
              <tbody>
                {clearing.allocations.map(allocation => (
                  <tr
                    key={allocation.index}
                    className={allocation.filled > 0n ? "filled" : "unfilled"}
                  >
                    <td>
                      <span className="swatch" style={{background: colorFor(allocation.index)}} />
                      {allocation.bid.label}
                    </td>
                    <td>{fmtWad(BigInt(allocation.bid.tick) * TICK_SIZE, 2)}</td>
                    <td>{fmtWad(allocation.bid.qty, 0)}</td>
                    <td>{fmtWad(allocation.filled, 0)}</td>
                    <td>{pct(allocation.filled, allocation.bid.qty)}</td>
                    <td>{fmtWad(allocation.paid, 2)}</td>
                    <td>{fmtWad(allocation.refund, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section>
        <h2>Where the MEV went</h2>
        <p className="section-note">
          A continuous market sells to whoever arrives first, at whatever price they named — so the
          right to be first is worth money, and someone will pay a builder for it. A batch has no
          first. Shuffle the arrival order below: the batch settles to the identical allocation, while
          the same book filled in arrival order does not.
        </p>

        <div className="compare">
          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">This contract — one price per batch</span>
              <span className={`pill ${batchAfter.clearingTick === clearing.clearingTick ? "good" : "warn"}`}>
                {shuffleSeed === 0
                  ? "shuffle to test"
                  : batchAfter.clearingTick === clearing.clearingTick
                    ? "unchanged"
                    : "changed"}
              </span>
            </div>
            <div className="panel-body" style={{paddingTop: 6}}>
              <table>
                <thead>
                  <tr>
                    <th>Bid</th>
                    <th>Filled before</th>
                    <th>Filled after</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((bid, index) => {
                    const before = filledBy(clearing.allocations, bid.label!);
                    const after = filledBy(batchAfter.allocations, bid.label!);
                    return (
                      <tr key={index}>
                        <td>
                          <span className="swatch" style={{background: colorFor(index)}} />
                          {bid.label}
                        </td>
                        <td>{fmtWad(before, 0)}</td>
                        <td className={before === after ? "delta-same" : "delta-down"}>{fmtWad(after, 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">Arrival order — first come, own price</span>
              <span className={`pill ${arrivalMoved && shuffleSeed > 0 ? "warn" : ""}`}>
                {shuffleSeed === 0 ? "shuffle to test" : arrivalMoved ? "reordering changed it" : "unchanged"}
              </span>
            </div>
            <div className="panel-body" style={{paddingTop: 6}}>
              <table>
                <thead>
                  <tr>
                    <th>Bid</th>
                    <th>Filled before</th>
                    <th>Filled after</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((bid, index) => {
                    const before = filledBy(arrivalBefore, bid.label!);
                    const after = filledBy(arrivalAfter, bid.label!);
                    return (
                      <tr key={index}>
                        <td>
                          <span className="swatch" style={{background: colorFor(index)}} />
                          {bid.label}
                        </td>
                        <td>{fmtWad(before, 0)}</td>
                        <td className={before === after ? "delta-same" : "delta-down"}>{fmtWad(after, 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="note" style={{marginBottom: 0}}>
                Average price paid: {fmtWad(averagePrice(arrivalAfter), 2)} in arrival order against{" "}
                {fmtWad(averagePrice(clearing.allocations), 2)} in the batch — the spread between them is
                what a searcher is bidding for.
              </p>
            </div>
          </div>
        </div>

        <div className="row" style={{marginTop: 14}}>
          <button className="primary" onClick={() => setShuffleSeed(s => s + 1)}>
            Shuffle the arrival order
          </button>
          <button className="ghost" onClick={() => setShuffleSeed(0)}>
            Reset
          </button>
        </div>
      </section>

      <section>
        <h2>Proof, not promises</h2>
        <p className="section-note">
          Everything above is the interface doing arithmetic, which is easy to get wrong and easier to
          fake. So the same book goes to the contract itself.
        </p>
        <EvmPanel params={params} bids={visible} clearing={clearing} />
      </section>
    </>
  );
}
