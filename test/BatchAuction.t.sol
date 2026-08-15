// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {BatchAuction} from "../src/BatchAuction.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract BatchAuctionTest is Test {
    MockERC20 internal base;
    MockERC20 internal quote;
    BatchAuction internal auction;

    address internal seller = address(0xA11CE);
    uint256 internal constant SUPPLY = 1_000e18;
    uint256 internal constant TICK_SIZE = 0.01e18; // one tick = 0.01 quote per whole base
    uint32 internal constant MAX_TICK = 4096;
    uint32 internal constant RESERVE_TICK = 50; // a reserve of 0.50
    uint64 internal constant DURATION = 1 days;

    function setUp() public {
        base = new MockERC20("Base", "BASE", 18);
        quote = new MockERC20("Quote", "USDC", 18);
        auction = _deploy();
    }

    /* ------------------------------------------------------------- helpers */

    function _deploy() internal returns (BatchAuction a) {
        vm.prank(seller);
        a = new BatchAuction(address(base), address(quote), SUPPLY, TICK_SIZE, MAX_TICK, RESERVE_TICK, DURATION);
        base.mint(seller, SUPPLY);
        vm.startPrank(seller);
        base.approve(address(a), type(uint256).max);
        a.fund();
        vm.stopPrank();
    }

    function _bidder(uint256 i) internal returns (address who) {
        who = address(uint160(0xB000 + i));
        quote.mint(who, 1e30);
        vm.startPrank(who);
        quote.approve(address(auction), type(uint256).max);
        vm.stopPrank();
    }

    function _bid(address who, uint32 tick, uint128 qty) internal returns (uint256 id) {
        vm.prank(who);
        id = auction.bid(tick, qty);
    }

    function _claim(address who, uint256 id) internal returns (uint256 filled, uint256 refund) {
        vm.prank(who);
        (filled, refund) = auction.claim(id);
    }

    /// @dev The obvious O(grid × bids) way to find the clearing tick: walk the grid
    ///      downwards and stop at the first tick the book covers. The contract must
    ///      always land on the same answer — that is the whole claim the Fenwick
    ///      verifier is making, so the fuzzer gets to check it thousands of times.
    function _naiveClearingTick(uint32[] memory ticks, uint256[] memory qtys) internal pure returns (uint32) {
        for (uint32 t = MAX_TICK; t > RESERVE_TICK; t--) {
            uint256 demand;
            for (uint256 i = 0; i < ticks.length; i++) {
                if (ticks[i] >= t) demand += qtys[i];
            }
            if (demand >= SUPPLY) return t;
        }
        return RESERVE_TICK;
    }

    /* --------------------------------------------------------------- units */

    function test_everyoneClearsAtOnePrice() public {
        address a = _bidder(1);
        address b = _bidder(2);
        address c = _bidder(3);

        _bid(a, 120, 400e18); // 1.20
        _bid(b, 100, 700e18); // 1.00
        _bid(c, 80, 400e18); //  0.80

        vm.warp(block.timestamp + DURATION);
        uint32 clearing = auction.previewClearingTick();
        assertEq(clearing, 100, "1.00 is covered, nothing above it is");

        auction.settle(clearing);
        assertEq(auction.clearingPrice(), 1e18);

        // The bid at 1.20 pays 1.00, exactly like the bid that only offered 1.00.
        // Bidding aggressively buys priority, never a worse price.
        (uint256 filledA, uint256 refundA) = _claim(a, 0);
        assertEq(filledA, 400e18);
        assertEq(refundA, 80e18, "escrowed at 1.20, billed at 1.00");

        // The marginal tick gets what the fills above it left: 1000 - 400.
        (uint256 filledB, uint256 refundB) = _claim(b, 1);
        assertEq(filledB, 600e18);
        assertEq(refundB, 100e18);

        // Below the clearing price nothing fills and the escrow comes back whole.
        (uint256 filledC, uint256 refundC) = _claim(c, 2);
        assertEq(filledC, 0);
        assertEq(refundC, auction.costOf(400e18, 80));
    }

    function test_proRataAtTheMarginalTick() public {
        address a = _bidder(1);
        address b = _bidder(2);
        address c = _bidder(3);

        _bid(a, 200, 400e18); // clears in full
        _bid(b, 100, 600e18); // marginal
        _bid(c, 100, 300e18); // marginal

        vm.warp(block.timestamp + DURATION);
        auction.settle(auction.previewClearingTick());
        assertEq(auction.clearingTick(), 100);

        (uint256 fa,) = _claim(a, 0);
        (uint256 fb,) = _claim(b, 1);
        (uint256 fc,) = _claim(c, 2);

        assertEq(fa, 400e18);
        // 600 of supply left, split 600:300 — two thirds and one third.
        assertEq(fb, 400e18);
        assertEq(fc, 200e18);
        assertEq(fa + fb + fc, SUPPLY);
    }

    function test_undersubscribedClearsAtTheReserve() public {
        address a = _bidder(1);
        _bid(a, 300, 100e18);

        vm.warp(block.timestamp + DURATION);
        auction.settle(auction.previewClearingTick());
        assertEq(auction.clearingTick(), RESERVE_TICK, "an uncovered book clears at the reserve");

        (uint256 filled,) = _claim(a, 0);
        assertEq(filled, 100e18, "a lone bid still fills in full");

        vm.prank(seller);
        (uint256 baseBack, uint256 quoteIn) = auction.sellerWithdraw();
        assertEq(baseBack, SUPPLY - 100e18, "the rest comes home");
        assertEq(quoteIn, auction.costOf(100e18, RESERVE_TICK), "sold at the reserve, not at the bid");
    }

    function test_rejectsEveryTickButTheClearingOne() public {
        _bid(_bidder(1), 120, 600e18);
        _bid(_bidder(2), 90, 600e18);

        vm.warp(block.timestamp + DURATION);
        uint32 clearing = auction.previewClearingTick();
        assertEq(clearing, 90);

        // Too high: 1.20 alone does not cover the supply.
        vm.expectRevert(BatchAuction.BadTick.selector);
        auction.settle(clearing + 1);
        // Too low: 0.89 is covered, but so is 0.90, so it is not the maximum.
        vm.expectRevert(BatchAuction.BadTick.selector);
        auction.settle(clearing - 1);
        // Under the reserve is not a price the seller ever offered.
        vm.expectRevert(BatchAuction.BadTick.selector);
        auction.settle(RESERVE_TICK - 1);

        auction.settle(clearing);
        assertTrue(auction.settled());
    }

    function test_biddingWindowIsEnforced() public {
        address a = _bidder(1);
        vm.expectRevert(BatchAuction.BiddingOpen.selector);
        auction.settle(RESERVE_TICK);

        vm.warp(block.timestamp + DURATION);
        vm.expectRevert(BatchAuction.BiddingClosed.selector);
        _bid(a, 100, 1e18);
    }

    function test_rejectsBidsOutsideTheGrid() public {
        address a = _bidder(1);
        vm.expectRevert(BatchAuction.TickTooLow.selector);
        _bid(a, RESERVE_TICK - 1, 1e18);
        vm.expectRevert(BatchAuction.TickTooHigh.selector);
        _bid(a, MAX_TICK + 1, 1e18);
        vm.expectRevert(BatchAuction.ZeroQty.selector);
        _bid(a, 100, 0);
    }

    function test_doubleClaimIsRejected() public {
        address a = _bidder(1);
        _bid(a, 100, 100e18);
        vm.warp(block.timestamp + DURATION);
        auction.settle(auction.previewClearingTick());
        _claim(a, 0);
        vm.expectRevert(BatchAuction.AlreadyClaimed.selector);
        auction.claim(0);
    }

    /* ---------------------------------------------------------------- fuzz */

    /// @notice Whatever the book looks like, the tree agrees with the naive walk, every
    ///         fill obeys the price rules, and the quote that went in comes back out.
    function testFuzz_agreesWithTheNaiveWalkAndConservesFunds(uint32[8] memory rawTicks, uint96[8] memory rawQtys)
        public
    {
        uint32[] memory ticks = new uint32[](8);
        uint256[] memory qtys = new uint256[](8);
        uint256 escrowed;

        for (uint256 i = 0; i < 8; i++) {
            ticks[i] = uint32(bound(rawTicks[i], RESERVE_TICK, MAX_TICK));
            qtys[i] = bound(rawQtys[i], 1, 500e18);
            _bid(_bidder(i + 1), ticks[i], uint128(qtys[i]));
            escrowed += auction.costOf(uint128(qtys[i]), ticks[i]);
        }

        vm.warp(block.timestamp + DURATION);

        uint32 expected = _naiveClearingTick(ticks, qtys);
        uint32 got = auction.previewClearingTick();
        assertEq(got, expected, "the tree descent must find the same tick as the walk");

        auction.settle(got);

        uint256 filledTotal;
        uint256 paidTotal;
        uint256 refundTotal;
        for (uint256 i = 0; i < 8; i++) {
            (uint256 filled, uint256 refund) = auction.claim(i);
            filledTotal += filled;
            refundTotal += refund;
            paidTotal += auction.costOf(uint128(filled), got);

            if (ticks[i] > got) assertEq(filled, qtys[i], "a bid above the clearing tick fills in full");
            if (ticks[i] < got) assertEq(filled, 0, "a bid below the clearing tick does not fill");
            // Nobody is ever billed above the price they signed.
            if (filled > 0) assertLe(auction.priceOf(got), auction.priceOf(ticks[i]), "billed above the limit");
        }

        assertLe(filledTotal, SUPPLY, "sold more base than was ever offered");
        assertEq(paidTotal + refundTotal, escrowed, "quote in must equal quote out");
        assertEq(quote.balanceOf(address(auction)), paidTotal, "only unwithdrawn proceeds may remain");
    }

    /// @notice The verifier is not merely correct, it is exclusive: nothing else settles.
    function testFuzz_noOtherTickCanSettle(uint32[6] memory rawTicks, uint96[6] memory rawQtys, uint32 rawGuess)
        public
    {
        for (uint256 i = 0; i < 6; i++) {
            uint32 tick = uint32(bound(rawTicks[i], RESERVE_TICK, MAX_TICK));
            uint256 qty = bound(rawQtys[i], 1, 400e18);
            _bid(_bidder(i + 1), tick, uint128(qty));
        }
        vm.warp(block.timestamp + DURATION);

        uint32 clearing = auction.previewClearingTick();
        uint32 guess = uint32(bound(rawGuess, RESERVE_TICK, MAX_TICK));
        vm.assume(guess != clearing);

        vm.expectRevert(BatchAuction.BadTick.selector);
        auction.settle(guess);
    }

    /* ----------------------------------------------------------------- gas */

    /// @notice Settlement must not care how large the book is — that is the point of
    ///         verifying a proposed tick instead of sorting for it.
    function test_settlementGasIsFlatInTheSizeOfTheBook() public {
        BatchAuction thin = auction;
        for (uint256 i = 0; i < 4; i++) {
            _bid(_bidder(i + 1), uint32(RESERVE_TICK + i * 11), 300e18);
        }

        auction = _deploy();
        for (uint256 i = 0; i < 150; i++) {
            _bid(_bidder(1000 + i), uint32(RESERVE_TICK + ((i * 37) % 900)), 20e18);
        }
        BatchAuction fat = auction;

        vm.warp(block.timestamp + DURATION);

        uint256 before = gasleft();
        thin.settle(thin.previewClearingTick());
        uint256 thinGas = before - gasleft();

        before = gasleft();
        fat.settle(fat.previewClearingTick());
        uint256 fatGas = before - gasleft();

        emit log_named_uint("settle gas,   4 bids", thinGas);
        emit log_named_uint("settle gas, 150 bids", fatGas);

        uint256 spread = fatGas > thinGas ? fatGas - thinGas : thinGas - fatGas;
        assertLt(spread, 25_000, "settlement cost must be flat in the number of bids");
    }
}
