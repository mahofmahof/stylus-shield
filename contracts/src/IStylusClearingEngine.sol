// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IStylusClearingEngine {
    struct IntentOrder {
        address trader;
        bool isBuy;
        uint128 amount;
        uint128 limitPrice;
    }

    struct Settlement {
        address trader;
        uint128 filled;
        uint128 refunded;
        uint128 payout;
    }

    /// @dev Totals cover only the revealed orders passed to the engine. Matched volume is
    /// one-sided; totalCleared counts both sides. For the ETH-only vault, payout equals filled.
    function clearBatch(uint64 batchId, IntentOrder[] calldata orders)
        external
        view
        returns (
            uint128 clearingPrice,
            uint128 matchedVolume,
            uint128 totalCleared,
            uint128 totalRefunded,
            Settlement[] memory settlements
        );

    /// @dev Canonical hash: keccak256(abi.encode(trader, batchId, isBuy, amount, limitPrice, salt)).
    /// Use a fresh high-entropy salt for every commitment, including across vault deployments.
    function verifyCommitment(
        bytes32 commitment,
        address trader,
        uint64 batchId,
        bool isBuy,
        uint128 amount,
        uint128 limitPrice,
        bytes32 salt
    ) external view returns (bool);
}

/// @dev The ABI exposed by this repository's positional Rust dispatcher.
interface IPositionalStylusClearingEngine {
    struct Order {
        bool isBuy;
        uint128 amount;
        uint128 limitPrice;
    }

    struct OrderSettlement {
        uint128 filled;
        uint128 refunded;
    }

    function clearBatch(Order[] calldata orders)
        external
        view
        returns (uint128, uint128, uint128, uint128, OrderSettlement[] memory);
}

/// @notice Translates the vault's addressed ABI to the Rust engine's positional ABI.
/// @dev Configure the vault with this adapter's address, not the positional engine's address.
contract StylusClearingEngineAdapter is IStylusClearingEngine {
    address public immutable engine;
    error InvalidRowCount();

    constructor(address engine_) {
        engine = engine_;
    }

    function clearBatch(uint64, IntentOrder[] calldata orders)
        external
        view
        returns (uint128 price, uint128 volume, uint128 cleared, uint128 refunded, Settlement[] memory settlements)
    {
        IPositionalStylusClearingEngine.Order[] memory
            positional = new IPositionalStylusClearingEngine.Order[](orders.length);
        for (uint256 i; i < orders.length; ++i) {
            positional[i] =
                IPositionalStylusClearingEngine.Order(orders[i].isBuy, orders[i].amount, orders[i].limitPrice);
        }
        IPositionalStylusClearingEngine.OrderSettlement[] memory rows;
        (price, volume, cleared, refunded, rows) = IPositionalStylusClearingEngine(engine).clearBatch(positional);
        if (rows.length != orders.length) revert InvalidRowCount();
        settlements = new Settlement[](rows.length);
        for (uint256 i; i < rows.length; ++i) {
            settlements[i] = Settlement(orders[i].trader, rows[i].filled, rows[i].refunded, rows[i].filled);
        }
    }

    function verifyCommitment(
        bytes32 commitment,
        address trader,
        uint64 batchId,
        bool isBuy,
        uint128 amount,
        uint128 limitPrice,
        bytes32 salt
    ) external view returns (bool) {
        // The Rust verifier already uses the addressed ABI; only clearing needs adaptation.
        return
            IStylusClearingEngine(engine).verifyCommitment(commitment, trader, batchId, isBuy, amount, limitPrice, salt);
    }
}
