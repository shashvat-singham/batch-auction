"use client";

import {useMemo, useRef, useState} from "react";
import {demandCurve, type AuctionParams, type Bid, type Clearing} from "../engine/clearing";
import {colorFor, fmtWad} from "../engine/format";

const W = 720;
const H = 380;
const M = {top: 20, right: 22, bottom: 36, left: 62};

type Props = {
  bids: Bid[];
  params: AuctionParams;
  clearing: Clearing;
  onSupplyChange: (supply: bigint) => void;
  onAddBid: (tick: number, qty: bigint) => void;
};

const toUnits = (value: bigint) => Number(value / 10n ** 12n) / 1e6;

/**
 * The book as a picture: price down the left, cumulative size across the bottom.
 *
 * The staircase is demand — every step is the size resting at one price, stacked from
 * the most aggressive bid down. The vertical line is the supply, and where it meets
 * the staircase is the clearing price, which is the whole settlement rule drawn in one
 * crossing. Dragging the supply line is the fastest way to feel why: move it right and
 * the seller reaches deeper into the book for a worse price, move it left and the
 * price climbs.
 */
export default function DemandChart({bids, params, clearing, onSupplyChange, onAddBid}: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragging, setDragging] = useState(false);
  const [hover, setHover] = useState<{x: number; y: number} | null>(null);

  const curve = useMemo(() => demandCurve(bids), [bids]);

  const totalDemand = curve.length ? curve[curve.length - 1].cumulative : 0n;
  const xMax = Math.max(toUnits(totalDemand), toUnits(params.supply)) * 1.18 || 1;
  const topTick = Math.max(...bids.map(b => b.tick), clearing.clearingTick, params.reserveTick + 20);
  const yMin = Math.max(0, params.reserveTick - Math.round((topTick - params.reserveTick) * 0.12));
  const yMax = topTick + Math.max(4, Math.round((topTick - yMin) * 0.1));

  const x = (units: number) => M.left + (units / xMax) * (W - M.left - M.right);
  const y = (tick: number) => M.top + (1 - (tick - yMin) / (yMax - yMin || 1)) * (H - M.top - M.bottom);
  const tickAt = (py: number) =>
    Math.round(yMin + (1 - (py - M.top) / (H - M.top - M.bottom)) * (yMax - yMin));
  const unitsAt = (px: number) => Math.max(0, ((px - M.left) / (W - M.left - M.right)) * xMax);

  // The staircase: hold a price across the size resting there, then drop to the next.
  const steps: string[] = [];
  let run = 0;
  curve.forEach(({tick, cumulative}, i) => {
    const to = toUnits(cumulative);
    if (i === 0) steps.push(`M ${x(0)} ${y(tick)}`);
    else steps.push(`L ${x(run)} ${y(tick)}`);
    steps.push(`L ${x(to)} ${y(tick)}`);
    run = to;
  });

  const area = curve.length
    ? `${steps.join(" ")} L ${x(run)} ${y(yMin)} L ${x(0)} ${y(yMin)} Z`
    : "";

  const supplyX = x(toUnits(params.supply));
  const clearingY = y(clearing.clearingTick);

  const pointerUnits = (event: React.PointerEvent) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    return {
      px: ((event.clientX - rect.left) / rect.width) * W,
      py: ((event.clientY - rect.top) / rect.height) * H
    };
  };

  const onMove = (event: React.PointerEvent) => {
    const point = pointerUnits(event);
    if (!point) return;
    setHover(point.px >= M.left && point.px <= W - M.right ? {x: point.px, y: point.py} : null);
    if (!dragging) return;
    const units = unitsAt(point.px);
    const supply = BigInt(Math.max(1, Math.round(units * 1e6))) * 10n ** 12n;
    onSupplyChange(supply);
  };

  const xLabels = Array.from({length: 5}, (_, i) => (xMax / 4) * i);
  const yLabels = Array.from({length: 5}, (_, i) => Math.round(yMin + ((yMax - yMin) / 4) * i));

  return (
    <div className="chart-shell">
      <div className="chart-hint">drag the supply line · click the grid to add a bid</div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        style={{width: "100%", height: "auto", display: "block"}}
        onPointerMove={onMove}
        onPointerUp={() => setDragging(false)}
        onPointerLeave={() => {
          setDragging(false);
          setHover(null);
        }}
        onClick={event => {
          const point = pointerUnits(event as unknown as React.PointerEvent);
          if (!point || dragging) return;
          if (point.px < M.left || point.px > W - M.right) return;
          const tick = Math.min(params.maxTick, Math.max(params.reserveTick, tickAt(point.py)));
          onAddBid(tick, params.supply / 5n);
        }}
      >
        {yLabels.map(tick => (
          <g key={`y${tick}`}>
            <line x1={M.left} x2={W - M.right} y1={y(tick)} y2={y(tick)} stroke="#161d27" strokeWidth={1} />
            <text x={M.left - 10} y={y(tick) + 3} textAnchor="end">
              {fmtWad(BigInt(tick) * params.tickSize, 2)}
            </text>
          </g>
        ))}
        {xLabels.map(units => (
          <text key={`x${units}`} x={x(units)} y={H - M.bottom + 16} textAnchor="middle">
            {units >= 1000 ? `${(units / 1000).toFixed(1)}k` : units.toFixed(0)}
          </text>
        ))}

        <text x={M.left - 10} y={M.top - 6} textAnchor="end" fill="#5d6c81">
          price
        </text>
        <text x={W - M.right} y={H - M.bottom + 16} textAnchor="end" fill="#5d6c81">
          cumulative size
        </text>

        {area && <path d={area} fill="rgba(75,214,181,0.07)" />}
        {steps.length > 0 && (
          <path d={steps.join(" ")} fill="none" stroke="#4bd6b5" strokeWidth={2} strokeLinejoin="round" />
        )}

        {/* Each bid, sitting at its own limit price. */}
        {bids.map((bid, i) => (
          <circle
            key={i}
            cx={x(toUnits(demandUpTo(curve, bid.tick)))}
            cy={y(bid.tick)}
            r={3.4}
            fill={colorFor(i)}
            stroke="#07090c"
            strokeWidth={1}
          />
        ))}

        {/* Where the supply runs out — the clearing price, and the reason for it. */}
        <line
          x1={M.left}
          x2={W - M.right}
          y1={clearingY}
          y2={clearingY}
          stroke="#f0b45f"
          strokeWidth={1}
          strokeDasharray="4 4"
        />
        <text x={W - M.right - 4} y={clearingY - 6} textAnchor="end" fill="#f0b45f">
          clears at {fmtWad(clearing.clearingPrice, 2)}
        </text>

        <line
          className="grab"
          x1={supplyX}
          x2={supplyX}
          y1={M.top}
          y2={H - M.bottom}
          stroke="#a78bfa"
          strokeWidth={dragging ? 2.5 : 1.5}
          onPointerDown={event => {
            event.stopPropagation();
            setDragging(true);
          }}
        />
        <rect
          className="grab"
          x={supplyX - 7}
          y={M.top - 9}
          width={14}
          height={14}
          rx={3}
          fill="#a78bfa"
          onPointerDown={event => {
            event.stopPropagation();
            setDragging(true);
          }}
        />
        <text x={supplyX + 12} y={M.top + 3} fill="#a78bfa">
          supply {fmtWad(params.supply, 0)}
        </text>

        {hover && (
          <g pointerEvents="none">
            <line x1={hover.x} x2={hover.x} y1={M.top} y2={H - M.bottom} stroke="#26303f" strokeWidth={1} />
            <text x={hover.x + 6} y={H - M.bottom - 6} fill="#8b9bb1">
              {fmtWad(BigInt(Math.max(0, tickAt(hover.y))) * params.tickSize, 2)} ·{" "}
              {unitsAt(hover.x).toFixed(0)}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

/** Cumulative size down to and including `tick`, for placing a bid's dot on the curve. */
function demandUpTo(curve: {tick: number; cumulative: bigint}[], tick: number): bigint {
  const point = curve.find(p => p.tick === tick);
  return point ? point.cumulative : 0n;
}
