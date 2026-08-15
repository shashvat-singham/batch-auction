// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title FenwickTree
/// @notice A binary indexed tree held in a storage mapping, over 1-indexed ticks.
/// @dev The auction needs one question answered cheaply: "how much size is bid at
///      or above tick t?" A plain array of per-tick totals answers it in O(n) — the
///      whole point of the design is that settlement must not walk the price grid.
///      A Fenwick tree answers it in O(log n) with one SLOAD per set bit, and each
///      bid costs O(log n) SSTOREs to insert. The tree is sparse by construction:
///      only the O(log n) nodes on a bid's update path are ever written, so an empty
///      grid of a million ticks costs nothing to declare.
library FenwickTree {
    /// @notice Add `delta` at `tick`.
    /// @param tree Storage mapping holding the tree nodes.
    /// @param size Number of ticks the tree covers (1..size).
    /// @param tick 1-indexed position to update.
    function add(mapping(uint256 => uint256) storage tree, uint256 size, uint256 tick, uint256 delta) internal {
        require(tick >= 1 && tick <= size, "FW: tick");
        unchecked {
            for (uint256 i = tick; i <= size; i += i & (~i + 1)) {
                tree[i] += delta;
            }
        }
    }

    /// @notice Sum of everything at ticks 1..tick. Returns 0 for tick == 0.
    function prefixSum(mapping(uint256 => uint256) storage tree, uint256 tick) internal view returns (uint256 sum) {
        unchecked {
            for (uint256 i = tick; i > 0; i -= i & (~i + 1)) {
                sum += tree[i];
            }
        }
    }
}
