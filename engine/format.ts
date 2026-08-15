import {WAD} from "./clearing";

/** A WAD-scaled amount as a readable decimal, without dragging in a formatting library. */
export function fmtWad(value: bigint, decimals = 2): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / WAD;
  const frac = abs % WAD;

  const scale = 10n ** BigInt(decimals);
  const rounded = (frac * scale + WAD / 2n) / WAD;
  const carried = rounded === scale;

  const wholeText = (whole + (carried ? 1n : 0n)).toLocaleString("en-US");
  if (decimals === 0) return `${negative ? "-" : ""}${wholeText}`;

  const fracText = (carried ? 0n : rounded).toString().padStart(decimals, "0");
  return `${negative ? "-" : ""}${wholeText}.${fracText}`;
}

export const fmtPrice = (tick: number, tickSize: bigint) => fmtWad(BigInt(tick) * tickSize, 2);

export const fmtGas = (gas: bigint | number) => Number(gas).toLocaleString("en-US");

/** Percentage of `part` in `whole`, as a display string. */
export function pct(part: bigint, whole: bigint, decimals = 1): string {
  if (whole === 0n) return "0.0%";
  const scaled = (part * 1000n * 10n ** BigInt(decimals)) / whole / 10n;
  return `${(Number(scaled) / 10 ** decimals).toFixed(decimals)}%`;
}

/** Deterministic per-bid colours, so a bid keeps its identity across every panel. */
export const BID_COLORS = [
  "#4bd6b5",
  "#a78bfa",
  "#f0b45f",
  "#6aa9f5",
  "#f2777a",
  "#5fd0a0",
  "#d98cd0",
  "#c3d05f",
  "#7fd3e8",
  "#f09b5f",
  "#9fa8f5",
  "#68d68a"
];

export const colorFor = (index: number) => BID_COLORS[index % BID_COLORS.length];
