// Lifts the compiled ABI and creation bytecode out of Foundry's `out/` into one JSON
// the web app can import. The app runs this bytecode for real, so the artifact is
// committed: what the browser executes is what `forge build` produced, not a retelling.
import {readFileSync, writeFileSync, mkdirSync} from "node:fs";

const pick = name => {
  const raw = JSON.parse(readFileSync(`out/${name}.sol/${name}.json`, "utf8"));
  return {abi: raw.abi, bytecode: raw.bytecode.object};
};

mkdirSync("artifacts", {recursive: true});
const out = {BatchAuction: pick("BatchAuction"), MockERC20: pick("MockERC20")};
writeFileSync("artifacts/index.json", JSON.stringify(out, null, 2));
console.log(
  Object.entries(out)
    .map(([k, v]) => `${k}: ${(v.bytecode.length / 2 - 1).toLocaleString()} bytes`)
    .join("\n")
);
