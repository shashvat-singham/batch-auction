// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FenwickTree} from "./FenwickTree.sol";

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title BatchAuction
/// @notice A sealed-window, uniform-clearing-price batch auction for selling a fixed
///         supply of one ERC-20 for another.
///
/// @dev Two ideas carry the design.
///
///      **One price for the whole batch.** Every bid in the window settles at the same
///      clearing price, so where a bid sits in the block — first, last, sandwiched —
///      changes nothing about what it pays. The ordering advantage that a continuous
///      market hands to whoever pays for priority simply has nothing to buy here.
///
///      **The contract never sorts.** Finding the clearing price by sorting bids is
///      O(n log n) and unbounded in gas, which is why on-chain auctions usually push
///      settlement off-chain and ask you to trust a solver. Here a solver still proposes
///      the clearing tick, but the contract *verifies* it in O(log n) — two Fenwick-tree
///      prefix queries prove the proposed tick is the unique one that clears the book.
///      A wrong proposal cannot be accepted, so the solver is untrusted and settlement
///      costs the same whether ten bids arrived or ten thousand.
///
///      Prices live on a fixed grid: tick `t` means `t * tickSize` quote units per WAD
///      of base. Bidders escrow their limit cost up front, so settlement is a pure
///      accounting step with no solvency question.
contract BatchAuction {
    using FenwickTree for mapping(uint256 => uint256);

    uint256 internal constant WAD = 1e18;

    struct Bid {
        address bidder;
        uint128 qty;
        uint32 tick;
        bool claimed;
    }

    /* ---------------------------------------------------------------- config */

    IERC20 public immutable base;
    IERC20 public immutable quote;
    address public immutable seller;
    /// @notice Base units offered.
    uint256 public immutable supply;
    /// @notice Quote units per WAD of base, per tick.
    uint256 public immutable tickSize;
    /// @notice Highest biddable tick; also the width of the Fenwick tree.
    uint32 public immutable maxTick;
    /// @notice Lowest biddable tick — the seller's reserve price.
    uint32 public immutable reserveTick;
    uint64 public immutable biddingDuration;

    /* ----------------------------------------------------------------- state */

    uint64 public bidEnd;
    bool public funded;
    bool public settled;

    Bid[] public bids;
    /// @dev Fenwick tree over ticks 1..maxTick, holding bid quantity by tick.
    mapping(uint256 => uint256) internal tree;
    /// @dev Exact quantity resting on each tick, for the pro-rata step.
    mapping(uint256 => uint256) public tickQty;
    uint256 public totalQty;

    /// @notice The winning tick. Every fill pays `clearingTick * tickSize`.
    uint32 public clearingTick;
    /// @dev Quantity strictly above the clearing tick — filled in full.
    uint256 public fullFillDemand;
    /// @dev Supply left for the clearing tick itself, shared pro rata.
    uint256 public marginalSupply;

    uint256 public sellerQuoteOwed;
    uint256 public sellerBaseOwed;

    /* ---------------------------------------------------------------- events */

    event Funded(uint64 bidEnd);
    event BidPlaced(uint256 indexed bidId, address indexed bidder, uint32 tick, uint128 qty, uint256 escrow);
    event Settled(uint32 clearingTick, uint256 clearingPrice, uint256 sold, uint256 unsold);
    event Claimed(uint256 indexed bidId, address indexed bidder, uint256 filled, uint256 paid, uint256 refunded);
    event SellerWithdrew(uint256 baseAmount, uint256 quoteAmount);

    /* ----------------------------------------------------------------- errors */

    error NotSeller();
    error AlreadyFunded();
    error NotFunded();
    error BiddingClosed();
    error BiddingOpen();
    error AlreadySettled();
    error NotSettled();
    error BadTick();
    error ZeroQty();
    error TickTooLow();
    error TickTooHigh();
    error AlreadyClaimed();
    error TransferFailed();

    constructor(
        address base_,
        address quote_,
        uint256 supply_,
        uint256 tickSize_,
        uint32 maxTick_,
        uint32 reserveTick_,
        uint64 biddingDuration_
    ) {
        require(supply_ > 0 && supply_ <= type(uint128).max, "supply");
        require(tickSize_ > 0, "tickSize");
        require(reserveTick_ >= 1 && reserveTick_ <= maxTick_, "ticks");
        base = IERC20(base_);
        quote = IERC20(quote_);
        seller = msg.sender;
        supply = supply_;
        tickSize = tickSize_;
        maxTick = maxTick_;
        reserveTick = reserveTick_;
        biddingDuration = biddingDuration_;
    }

    /* ------------------------------------------------------------ lifecycle */

    /// @notice Seller escrows the whole supply, which opens the bidding window.
    function fund() external {
        if (msg.sender != seller) revert NotSeller();
        if (funded) revert AlreadyFunded();
        funded = true;
        bidEnd = uint64(block.timestamp) + biddingDuration;
        _pull(base, msg.sender, supply);
        emit Funded(bidEnd);
    }

    /// @notice Bid `qty` base units at a limit price of `tick * tickSize` per WAD.
    /// @dev The bidder escrows the full limit cost now. Because the clearing price can
    ///      only be at or below their own tick, and their fill can only be at or below
    ///      their own size, the escrow always covers the bill — settlement can never
    ///      discover a shortfall, and no bid can fail to pay.
    function bid(uint32 tick, uint128 qty) external returns (uint256 bidId) {
        if (!funded) revert NotFunded();
        if (block.timestamp >= bidEnd) revert BiddingClosed();
        if (qty == 0) revert ZeroQty();
        if (tick < reserveTick) revert TickTooLow();
        if (tick > maxTick) revert TickTooHigh();

        uint256 escrow = costOf(qty, tick);
        bidId = bids.length;
        bids.push(Bid({bidder: msg.sender, qty: qty, tick: tick, claimed: false}));

        tree.add(maxTick, tick, qty);
        tickQty[tick] += qty;
        totalQty += qty;

        _pull(quote, msg.sender, escrow);
        emit BidPlaced(bidId, msg.sender, tick, qty, escrow);
    }

    /// @notice Settle the batch at `proposedTick`, which the contract verifies.
    /// @dev Demand `D(t)` — the quantity bid at or above tick `t` — is non-increasing
    ///      in `t`. The clearing tick is the highest `t` whose demand still covers the
    ///      supply, so it is pinned by exactly two facts:
    ///
    ///        D(t)   >= supply   (this tick is covered — or the book never covered the
    ///                            supply at all, in which case the reserve clears it)
    ///        D(t+1) <  supply   (no higher tick is)
    ///
    ///      Both are prefix queries, so verification is O(log n) and independent of how
    ///      many bids arrived. Anyone may settle: a wrong tick fails one of the two
    ///      checks, so the solver needs no permission and deserves no trust.
    function settle(uint32 proposedTick) external {
        if (!funded) revert NotFunded();
        if (block.timestamp < bidEnd) revert BiddingOpen();
        if (settled) revert AlreadySettled();
        if (proposedTick < reserveTick || proposedTick > maxTick) revert BadTick();

        uint256 above = demandAtOrAbove(proposedTick);
        uint256 aboveNext = proposedTick == maxTick ? 0 : demandAtOrAbove(proposedTick + 1);

        // Too low: some higher tick also clears the supply.
        if (aboveNext >= supply) revert BadTick();
        // Too high: this tick is not covered, and only the reserve may clear uncovered.
        if (above < supply && proposedTick != reserveTick) revert BadTick();

        settled = true;
        clearingTick = proposedTick;
        fullFillDemand = aboveNext;
        uint256 margin = supply - aboveNext; // aboveNext < supply, so this is positive
        marginalSupply = margin;

        uint256 atTick = tickQty[proposedTick];
        uint256 sold = aboveNext + (margin < atTick ? margin : atTick);
        sellerBaseOwed = supply - sold;

        emit Settled(proposedTick, priceOf(proposedTick), sold, supply - sold);
    }

    /// @notice Collect a bid's fill and the unspent part of its escrow.
    function claim(uint256 bidId) external returns (uint256 filled, uint256 refund) {
        if (!settled) revert NotSettled();
        Bid storage b = bids[bidId];
        if (b.claimed) revert AlreadyClaimed();
        b.claimed = true;

        filled = fillOf(bidId);
        uint256 escrow = costOf(b.qty, b.tick);
        uint256 paid = costOf(uint128(filled), clearingTick);
        refund = escrow - paid; // fill <= qty and clearingTick <= b.tick, so paid <= escrow

        sellerQuoteOwed += paid;

        emit Claimed(bidId, b.bidder, filled, paid, refund);
        if (filled > 0) _push(base, b.bidder, filled);
        if (refund > 0) _push(quote, b.bidder, refund);
    }

    /// @notice Seller collects unsold supply and proceeds accrued so far.
    /// @dev Proceeds accrue as bids are claimed rather than in one lump, so the seller
    ///      is never paid out of quote that still belongs to an unclaimed bidder.
    function sellerWithdraw() external returns (uint256 baseAmount, uint256 quoteAmount) {
        if (!settled) revert NotSettled();
        baseAmount = sellerBaseOwed;
        quoteAmount = sellerQuoteOwed;
        sellerBaseOwed = 0;
        sellerQuoteOwed = 0;
        emit SellerWithdrew(baseAmount, quoteAmount);
        if (baseAmount > 0) _push(base, seller, baseAmount);
        if (quoteAmount > 0) _push(quote, seller, quoteAmount);
    }

    /* --------------------------------------------------------------- reading */

    /// @notice Quantity bid at or above `tick`.
    function demandAtOrAbove(uint256 tick) public view returns (uint256) {
        if (tick <= 1) return totalQty;
        return totalQty - tree.prefixSum(tick - 1);
    }

    /// @notice The tick that settlement will accept, found by descending the tree.
    /// @dev Walking the grid to find it would be O(n). Descending the Fenwick tree —
    ///      taking the largest jump whose cumulative demand still leaves the supply
    ///      covered — finds it in O(log n), so even a solver reading over RPC does one
    ///      cheap `eth_call` rather than paging the whole book.
    function previewClearingTick() external view returns (uint32) {
        if (totalQty < supply) return reserveTick;

        // Largest `pos` with prefixSum(pos) <= totalQty - supply; the clearing tick is
        // the next one up, because demand at pos+1 is totalQty - prefixSum(pos).
        uint256 target = totalQty - supply;
        uint256 pos = 0;
        uint256 pw = 1;
        while (pw << 1 <= maxTick) pw <<= 1;
        for (; pw > 0; pw >>= 1) {
            uint256 next = pos + pw;
            if (next <= maxTick && tree[next] <= target) {
                pos = next;
                target -= tree[next];
            }
        }

        uint256 tick = pos + 1;
        if (tick < reserveTick) tick = reserveTick;
        if (tick > maxTick) tick = maxTick;
        return uint32(tick);
    }

    /// @notice How much base `bidId` receives once settled.
    /// @dev Above the clearing tick a bid fills in full. On it, bids share whatever
    ///      supply the fills above left behind, in proportion to size — the flooring
    ///      is what keeps the sum inside the supply. Below it, nothing.
    function fillOf(uint256 bidId) public view returns (uint256) {
        if (!settled) return 0;
        Bid storage b = bids[bidId];
        if (b.tick > clearingTick) return b.qty;
        if (b.tick < clearingTick) return 0;

        uint256 atTick = tickQty[clearingTick];
        if (atTick == 0) return 0;
        uint256 share = (uint256(b.qty) * marginalSupply) / atTick;
        return share > b.qty ? b.qty : share;
    }

    function priceOf(uint256 tick) public view returns (uint256) {
        return tick * tickSize;
    }

    /// @notice Quote cost of `qty` base at `tick`, rounded up.
    /// @dev Rounding up is deliberate and consistent: escrow and payment use the same
    ///      function, so a rounding step can never leave a bid a wei short of its bill.
    function costOf(uint128 qty, uint256 tick) public view returns (uint256) {
        uint256 numerator = uint256(qty) * priceOf(tick);
        return (numerator + WAD - 1) / WAD;
    }

    function bidCount() external view returns (uint256) {
        return bids.length;
    }

    function clearingPrice() external view returns (uint256) {
        return priceOf(clearingTick);
    }

    /* --------------------------------------------------------------- private */

    function _pull(IERC20 token, address from, uint256 amount) private {
        (bool ok, bytes memory data) =
            address(token).call(abi.encodeCall(IERC20.transferFrom, (from, address(this), amount)));
        if (!ok || (data.length > 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _push(IERC20 token, address to, uint256 amount) private {
        (bool ok, bytes memory data) = address(token).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!ok || (data.length > 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
