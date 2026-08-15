// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {FenwickTree} from "../src/FenwickTree.sol";

/// @dev A library call is inlined into its caller, so a revert inside one cannot be
///      caught at a deeper call depth than the cheatcode. This wrapper gives the
///      guard clauses a real external frame to revert in.
contract FenwickWrapper {
    using FenwickTree for mapping(uint256 => uint256);

    mapping(uint256 => uint256) internal tree;

    function add(uint256 size, uint256 tick, uint256 delta) external {
        tree.add(size, tick, delta);
    }
}

/// @dev The tree only earns its place if it answers exactly what a plain array would,
///      so every fuzz run builds both and compares them tick by tick.
contract FenwickTreeTest is Test {
    using FenwickTree for mapping(uint256 => uint256);

    uint256 internal constant SIZE = 64;

    mapping(uint256 => uint256) internal tree;
    uint256[SIZE + 1] internal flat;

    function testFuzz_matchesAPlainArray(uint8[16] memory rawTicks, uint64[16] memory rawDeltas) public {
        for (uint256 i = 0; i < 16; i++) {
            uint256 tick = bound(rawTicks[i], 1, SIZE);
            uint256 delta = bound(rawDeltas[i], 0, type(uint64).max);
            tree.add(SIZE, tick, delta);
            flat[tick] += delta;
        }

        uint256 running;
        for (uint256 t = 1; t <= SIZE; t++) {
            running += flat[t];
            assertEq(tree.prefixSum(t), running, "prefix sum diverged from the array");
        }
    }

    function test_emptyTreeReadsZero() public view {
        assertEq(tree.prefixSum(0), 0);
        assertEq(tree.prefixSum(SIZE), 0);
    }

    function test_rejectsTicksOutsideTheGrid() public {
        FenwickWrapper wrapper = new FenwickWrapper();
        vm.expectRevert(bytes("FW: tick"));
        wrapper.add(SIZE, 0, 1);
        vm.expectRevert(bytes("FW: tick"));
        wrapper.add(SIZE, SIZE + 1, 1);
    }

    /// @notice Updating and reading stay logarithmic, which is the only reason the
    ///         auction can afford to keep its book on-chain at all.
    function test_costsStayLogarithmic() public {
        uint256 before = gasleft();
        tree.add(SIZE, 37, 1e18);
        uint256 coldWrite = before - gasleft();

        before = gasleft();
        tree.prefixSum(SIZE);
        uint256 read = before - gasleft();

        emit log_named_uint("cold insert gas", coldWrite);
        emit log_named_uint("full prefix read gas", read);
        assertLt(coldWrite, 160_000, "an insert touches log2(64) = 6 nodes, not 64");
        assertLt(read, 20_000, "a read touches at most log2(64) nodes");
    }
}
