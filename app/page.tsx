import AuctionLab from "../components/AuctionLab";

const REPO = "https://github.com/shashvat-singham/batch-auction";

export default function Page() {
  return (
    <main className="wrap">
      <header className="masthead">
        <div className="eyebrow">Solidity · uniform-price settlement · O(log n)</div>
        <h1>One clearing price for the whole block.</h1>
        <p className="lede">
          A continuous market sells to whoever gets there first, at whatever price they named — which is
          why the right to be first is worth paying a builder for. This auction collects bids for a
          window and settles every one of them at a single price, so a bid&apos;s position in the block
          buys nothing.
        </p>
        <p className="lede">
          The hard part is doing that on-chain. Finding a clearing price by sorting the book is
          O(n log n) and unbounded in gas, so most designs hand settlement to an off-chain solver and
          ask you to trust it. Here the solver still proposes the price — but the contract{" "}
          <em>verifies</em> it with two Fenwick-tree prefix queries, in gas that does not grow with the
          number of bids. A wrong proposal cannot be accepted, so the solver never needs to be trusted.
        </p>
        <div className="masthead-links">
          <a href={REPO}>source ↗</a>
          <a href={`${REPO}/blob/main/src/BatchAuction.sol`}>BatchAuction.sol ↗</a>
          <a href={`${REPO}/blob/main/src/FenwickTree.sol`}>FenwickTree.sol ↗</a>
          <a href={`${REPO}#what-is-actually-proved`}>what the tests prove ↗</a>
        </div>
      </header>

      <AuctionLab />

      <section>
        <h2>Why the check is only two queries</h2>
        <p className="section-note">
          Write <code>D(t)</code> for the quantity bid at or above tick <code>t</code>. Raising the
          price can only lose bids, never gain them, so <code>D</code> falls as <code>t</code> rises.
          The clearing tick is the highest price the book still covers, which two facts pin down
          exactly:
        </p>
        <div className="panel">
          <div className="panel-body">
            <table>
              <tbody>
                <tr>
                  <td style={{width: 190}}>
                    <code>D(t) ≥ supply</code>
                  </td>
                  <td style={{textAlign: "left", color: "var(--muted)"}}>
                    this price is covered — or the book never covered the supply at all, and the
                    seller&apos;s reserve clears it
                  </td>
                </tr>
                <tr>
                  <td>
                    <code>D(t+1) &lt; supply</code>
                  </td>
                  <td style={{textAlign: "left", color: "var(--muted)"}}>
                    and no higher price is, so this one is the highest that works
                  </td>
                </tr>
              </tbody>
            </table>
            <p className="note" style={{marginBottom: 0, marginTop: 14}}>
              Both are prefix sums over the price grid, and a Fenwick tree answers a prefix sum in
              O(log n). Because <code>D</code> is monotone, exactly one tick satisfies both — so
              verifying is not a weaker form of computing the answer, it is the same answer reached for
              a fraction of the gas. A fuzz test throws random books and random wrong ticks at it a few
              thousand times a run to keep that honest.
            </p>
          </div>
        </div>
      </section>

      <section>
        <h2>What is actually proved</h2>
        <div className="panel">
          <div className="panel-body">
            <table>
              <thead>
                <tr>
                  <th>Property</th>
                  <th style={{textAlign: "left", paddingLeft: 18}}>How it is held down</th>
                </tr>
              </thead>
              <tbody>
                {[
                  [
                    "The verifier finds the right price",
                    "a fuzz test builds a random book, walks the whole grid the slow way, and demands the tree agree"
                  ],
                  [
                    "No other price can settle",
                    "the same fuzzer proposes random wrong ticks and requires every one of them to revert"
                  ],
                  [
                    "Money is conserved",
                    "an invariant run drives bids, settlement, claims and withdrawals in random order over 128,000 calls and re-weighs both balances after every one"
                  ],
                  [
                    "Nobody pays above their limit",
                    "checked per bid on every fuzz run, alongside full fills above the clearing tick and none below it"
                  ],
                  [
                    "Settlement is flat in the size of the book",
                    "settling 4 bids and 40 bids is measured on a real EVM and the gap held under 10,000 gas"
                  ],
                  [
                    "This page is not lying",
                    "the TypeScript engine driving the charts is replayed against the compiled bytecode and held to wei-exact agreement on every fill and refund"
                  ]
                ].map(([property, how]) => (
                  <tr key={property}>
                    <td style={{width: 300}}>{property}</td>
                    <td style={{textAlign: "left", paddingLeft: 18, color: "var(--muted)"}}>{how}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <p className="note" style={{marginTop: 14}}>
          Not claimed: sealed bids. A batch removes the value of being first, not the value of seeing
          the book — bids are public while the window is open, so a late bidder can still price against
          what they can see. The commit–reveal variant that would close that is in the README as
          honest future work, not as a feature.
        </p>
      </section>

      <footer>
        <span>Shashvat Singham · Solidity, Foundry, Next.js</span>
        <span>
          <a href={REPO}>github.com/shashvat-singham/batch-auction</a>
        </span>
      </footer>
    </main>
  );
}
