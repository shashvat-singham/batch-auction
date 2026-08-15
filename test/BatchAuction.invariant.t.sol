// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {BatchAuction} from "../src/BatchAuction.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

/// @notice Drives the auction the way strangers would: bids in any order, from any
///         actor, settlement whenever the window happens to be over, claims and
///         withdrawals interleaved and repeated. Every token that moves is counted
///         into a ghost total so the invariants can weigh the contract's balance
///         against what it was actually handed.
contract AuctionHandler is Test {
    BatchAuction public auction;
    MockERC20 public base;
    MockERC20 public quote;
    address public seller;

    uint256 public quoteIn;
    uint256 public quoteOut;
    uint256 public baseOut;
    uint256 public settleAttempts;

    address[] internal actors;

    constructor(BatchAuction auction_, MockERC20 base_, MockERC20 quote_, address seller_) {
        auction = auction_;
        base = base_;
        quote = quote_;
        seller = seller_;
        for (uint256 i = 0; i < 5; i++) {
            address actor = address(uint160(0xACC0 + i));
            actors.push(actor);
            quote.mint(actor, 1e30);
            vm.prank(actor);
            quote.approve(address(auction), type(uint256).max);
        }
    }

    function bid(uint256 actorSeed, uint32 rawTick, uint96 rawQty) external {
        if (block.timestamp >= auction.bidEnd()) return;
        address actor = actors[actorSeed % actors.length];
        uint32 tick = uint32(bound(rawTick, auction.reserveTick(), auction.maxTick()));
        uint128 qty = uint128(bound(rawQty, 1, 400e18));

        uint256 escrow = auction.costOf(qty, tick);
        vm.prank(actor);
        auction.bid(tick, qty);
        quoteIn += escrow;
    }

    /// @dev Settlement is attempted with the tick the tree points at, and sometimes
    ///      with a neighbouring one — a wrong proposal must simply bounce.
    function settle(uint256 skew) external {
        if (auction.settled()) return;
        vm.warp(auction.bidEnd());
        uint32 clearing = auction.previewClearingTick();
        uint32 proposed = clearing;
        if (skew % 3 == 1 && clearing < auction.maxTick()) proposed = clearing + 1;
        if (skew % 3 == 2 && clearing > auction.reserveTick()) proposed = clearing - 1;

        settleAttempts++;
        try auction.settle(proposed) {
            require(proposed == clearing, "a tick that is not the clearing tick settled");
        } catch {}
    }

    function claim(uint256 idSeed) external {
        if (!auction.settled()) return;
        uint256 count = auction.bidCount();
        if (count == 0) return;
        uint256 id = idSeed % count;
        (,,, bool claimed) = auction.bids(id);
        if (claimed) return;

        (uint256 filled, uint256 refund) = auction.claim(id);
        baseOut += filled;
        quoteOut += refund;
    }

    function sellerWithdraw() external {
        if (!auction.settled()) return;
        vm.prank(seller);
        (uint256 baseAmount, uint256 quoteAmount) = auction.sellerWithdraw();
        baseOut += baseAmount;
        quoteOut += quoteAmount;
    }
}

contract BatchAuctionInvariantTest is Test {
    MockERC20 internal base;
    MockERC20 internal quote;
    BatchAuction internal auction;
    AuctionHandler internal handler;

    address internal seller = address(0xA11CE);
    uint256 internal constant SUPPLY = 1_000e18;

    function setUp() public {
        base = new MockERC20("Base", "BASE", 18);
        quote = new MockERC20("Quote", "USDC", 18);

        vm.prank(seller);
        auction = new BatchAuction(address(base), address(quote), SUPPLY, 0.01e18, 4096, 50, 1 days);

        base.mint(seller, SUPPLY);
        vm.startPrank(seller);
        base.approve(address(auction), type(uint256).max);
        auction.fund();
        vm.stopPrank();

        handler = new AuctionHandler(auction, base, quote, seller);
        targetContract(address(handler));
    }

    /// @notice Base never multiplies and never evaporates: what the contract still holds
    ///         plus what it has handed out is exactly the supply the seller escrowed.
    function invariant_baseIsConserved() public view {
        assertEq(base.balanceOf(address(auction)) + handler.baseOut(), SUPPLY);
    }

    /// @notice Quote is the bidders' money until settlement says otherwise. What the
    ///         contract holds plus what it paid out equals every wei escrowed.
    function invariant_quoteIsConserved() public view {
        assertEq(quote.balanceOf(address(auction)) + handler.quoteOut(), handler.quoteIn());
    }

    /// @notice A settled auction is settled at the one tick that clears the book.
    function invariant_theClearingTickStillVerifies() public view {
        if (!auction.settled()) return;
        uint32 c = auction.clearingTick();
        uint256 above = auction.demandAtOrAbove(c);
        uint256 aboveNext = c == auction.maxTick() ? 0 : auction.demandAtOrAbove(c + 1);
        assertLt(aboveNext, SUPPLY, "a higher tick also cleared the supply");
        assertTrue(above >= SUPPLY || c == auction.reserveTick(), "the clearing tick was never covered");
    }

    /// @notice The seller can never be owed base the bidders are also owed.
    function invariant_allocationsFitInsideTheSupply() public view {
        if (!auction.settled()) return;
        uint256 stillOwed;
        uint256 count = auction.bidCount();
        for (uint256 i = 0; i < count; i++) {
            (,,, bool claimed) = auction.bids(i);
            if (!claimed) stillOwed += auction.fillOf(i);
        }
        assertLe(stillOwed + auction.sellerBaseOwed(), base.balanceOf(address(auction)));
    }
}
