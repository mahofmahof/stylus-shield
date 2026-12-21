// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IStylusClearingEngine} from "./IStylusClearingEngine.sol";

/// @notice ETH-only commit/reveal vault with an optional Stylus clearing backend.
/// @dev Equal ETH notionals cross at a uniform price. No second asset changes hands:
/// filled ETH is paid out one-for-one, and unfilled ETH is refunded. The price is a
/// matching criterion, not a conversion rate. ETH deposits are public at commit time;
/// side and limit price are hidden until revealed if traders use high-entropy salts.
contract StylusShieldVault {
    enum Phase {
        Commit,
        Reveal,
        AwaitingSettlement,
        Cleared,
        Expired
    }

    struct Batch {
        address engine;
        uint64 commitDeadline;
        uint64 revealDeadline;
        uint64 settleDeadline;
        uint8 revealedCount;
        bool cleared;
        uint128 totalEscrowed; // Historical; never decremented by withdrawals.
        uint128 totalRevealed;
        uint128 outstandingEscrow;
        uint128 clearingPrice;
        uint128 matchedVolume;
        uint128 totalCleared;
        uint128 totalRefunded; // Once cleared, includes all unrevealed deposits, even if already withdrawn.
    }

    struct Intent {
        bytes32 commitment;
        uint128 amount;
        uint128 limitPrice;
        uint128 filled;
        uint128 claimable;
        uint8 commitIndex; // One-based, also indicates existence.
        bool isBuy;
        bool revealed;
        bool withdrawn;
    }

    struct Result {
        uint128 price;
        uint128 volume;
        uint128 cleared;
        uint128 refunded;
        IStylusClearingEngine.Settlement[] settlements;
    }

    error Unauthorized();
    error UnknownBatch();
    error InvalidDuration();
    error WrongPhase();
    error InvalidDeposit();
    error BatchCapacity();
    error AlreadyCommitted();
    error NoIntent();
    error AlreadyRevealed();
    error AmountMismatch();
    error InvalidCommitment();
    error InvalidEngineResponse();
    error InsufficientBridgeGas();
    error InvalidSettlement();
    error AlreadyWithdrawn();
    error ReentrantCall();
    error TransferFailed();

    event StylusEngineSet(address indexed engine);
    event BatchCreated(
        uint64 indexed batchId,
        address indexed engine,
        uint64 commitDeadline,
        uint64 revealDeadline,
        uint64 settleDeadline
    );
    event IntentCommitted(uint64 indexed batchId, address indexed trader, bytes32 commitment, uint128 deposit);
    event IntentRevealed(
        uint64 indexed batchId, address indexed trader, bool isBuy, uint128 amount, uint128 limitPrice
    );
    event BatchCleared(
        uint64 indexed batchId,
        uint128 clearingPrice,
        uint128 matchedVolume,
        uint128 totalCleared,
        uint128 totalRefunded,
        bool usedStylus
    );
    event SettlementClaimed(uint64 indexed batchId, address indexed trader, uint128 amount);
    event IntentCancelled(uint64 indexed batchId, address indexed trader, uint128 amount);

    uint256 public constant MAX_ORDERS = 64;
    uint64 public constant SETTLEMENT_WINDOW = 1 days;
    uint256 private constant CLEAR_GAS = 5_000_000;
    uint256 private constant VERIFY_GAS = 100_000;

    address public immutable owner = msg.sender;
    address public stylusEngine;
    uint64 public batchCount;
    uint256 private _lock = 1;
    mapping(uint64 => Batch) private _batches;
    mapping(uint64 => address[]) private _traders;
    mapping(uint64 => mapping(address => Intent)) public intents;

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert ReentrantCall();
        _lock = 2;
        _;
        _lock = 1;
    }

    /// @notice Change the engine for future batches only; zero selects Solidity.
    /// @dev Use a non-upgradeable engine if its clearing policy must be immutable for open batches.
    function setStylusEngine(address engine) external onlyOwner {
        stylusEngine = engine;
        emit StylusEngineSet(engine);
    }

    function createBatch(uint64 commitDuration, uint64 revealDuration) external onlyOwner returns (uint64 batchId) {
        uint256 commitEnd = block.timestamp + commitDuration;
        uint256 revealEnd = commitEnd + revealDuration;
        uint256 settleEnd = revealEnd + SETTLEMENT_WINDOW;
        if (commitDuration == 0 || revealDuration == 0 || settleEnd > type(uint64).max) revert InvalidDuration();

        batchId = ++batchCount;
        Batch storage b = _batches[batchId];
        b.engine = stylusEngine;
        b.commitDeadline = uint64(commitEnd);
        b.revealDeadline = uint64(revealEnd);
        b.settleDeadline = uint64(settleEnd);
        emit BatchCreated(batchId, b.engine, b.commitDeadline, b.revealDeadline, b.settleDeadline);
    }

    function batches(uint64 batchId) external view returns (Batch memory) {
        return _batch(batchId);
    }

    function phase(uint64 batchId) public view returns (Phase) {
        Batch storage b = _batch(batchId);
        if (b.cleared) return Phase.Cleared;
        if (block.timestamp < b.commitDeadline) return Phase.Commit;
        if (block.timestamp < b.revealDeadline) return Phase.Reveal;
        if (block.timestamp < b.settleDeadline) return Phase.AwaitingSettlement;
        return Phase.Expired;
    }

    function commitmentFor(address trader, uint64 batchId, bool isBuy, uint128 amount, uint128 limitPrice, bytes32 salt)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(trader, batchId, isBuy, amount, limitPrice, salt));
    }

    function commitIntent(uint64 batchId, bytes32 commitment) external payable {
        if (phase(batchId) != Phase.Commit) revert WrongPhase();
        Batch storage b = _batches[batchId];
        if (msg.value == 0 || msg.value > type(uint128).max - b.totalEscrowed) revert InvalidDeposit();
        Intent storage intent = intents[batchId][msg.sender];
        if (intent.commitIndex != 0) revert AlreadyCommitted();
        address[] storage traders = _traders[batchId];
        if (traders.length == MAX_ORDERS) revert BatchCapacity();

        traders.push(msg.sender);
        intent.commitment = commitment;
        intent.amount = uint128(msg.value);
        intent.commitIndex = uint8(traders.length);
        b.totalEscrowed += intent.amount;
        b.outstandingEscrow += intent.amount;
        emit IntentCommitted(batchId, msg.sender, commitment, intent.amount);
    }

    function revealIntent(uint64 batchId, bool isBuy, uint128 amount, uint128 limitPrice, bytes32 salt) external {
        if (phase(batchId) != Phase.Reveal) revert WrongPhase();
        Batch storage b = _batches[batchId];
        Intent storage intent = intents[batchId][msg.sender];
        if (intent.commitIndex == 0) revert NoIntent();
        if (intent.revealed) revert AlreadyRevealed();
        if (amount != intent.amount) revert AmountMismatch();
        if (commitmentFor(msg.sender, batchId, isBuy, amount, limitPrice, salt) != intent.commitment) {
            revert InvalidCommitment();
        }
        if (b.engine != address(0)) {
            bytes memory response = _staticcall(
                b.engine,
                abi.encodeCall(
                    IStylusClearingEngine.verifyCommitment,
                    (intent.commitment, msg.sender, batchId, isBuy, amount, limitPrice, salt)
                ),
                VERIFY_GAS,
                32
            );
            // Unavailable verifier falls back to the canonical check above. Respect explicit false.
            if (response.length != 0) {
                if (response.length != 32 || _word(response, 0) > 1) revert InvalidEngineResponse();
                if (_word(response, 0) == 0) revert InvalidCommitment();
            }
        }

        intent.isBuy = isBuy;
        intent.limitPrice = limitPrice;
        intent.revealed = true;
        b.totalRevealed += amount;
        ++b.revealedCount;
        emit IntentRevealed(batchId, msg.sender, isBuy, amount, limitPrice);
    }

    function settleBatch(uint64 batchId) external {
        if (phase(batchId) != Phase.AwaitingSettlement) revert WrongPhase();
        Batch storage b = _batches[batchId];
        IStylusClearingEngine.IntentOrder[] memory orders = _orders(batchId, b.revealedCount);
        (bool usedStylus, Result memory r) = _routeClear(b.engine, batchId, orders);
        if (!usedStylus) r = _clearLocally(orders, b.totalRevealed);
        _recordSettlements(batchId, b, r);

        b.cleared = true;
        b.clearingPrice = r.price;
        b.matchedVolume = r.volume;
        b.totalCleared = r.cleared;
        b.totalRefunded = r.refunded + (b.totalEscrowed - b.totalRevealed);
        if (uint256(b.totalCleared) + b.totalRefunded != b.totalEscrowed) revert InvalidSettlement();
        emit BatchCleared(batchId, r.price, r.volume, r.cleared, b.totalRefunded, usedStylus);
    }

    function claimSettlement(uint64 batchId) external nonReentrant {
        Batch storage b = _batch(batchId);
        if (!b.cleared) revert WrongPhase();
        Intent storage intent = intents[batchId][msg.sender];
        if (!intent.revealed) revert NoIntent();
        uint128 amount = intent.claimable;
        _withdraw(b, intent, amount);
        emit SettlementClaimed(batchId, msg.sender, amount);
    }

    function cancelExpiredIntent(uint64 batchId) external nonReentrant {
        Batch storage b = _batch(batchId);
        Intent storage intent = intents[batchId][msg.sender];
        if (intent.commitIndex == 0) revert NoIntent();
        if (intent.revealed ? (b.cleared || block.timestamp < b.settleDeadline) : block.timestamp < b.revealDeadline) {
            revert WrongPhase();
        }
        _withdraw(b, intent, intent.amount);
        emit IntentCancelled(batchId, msg.sender, intent.amount);
    }

    function _withdraw(Batch storage b, Intent storage intent, uint128 amount) private {
        if (intent.withdrawn) revert AlreadyWithdrawn();
        intent.withdrawn = true;
        intent.claimable = 0;
        b.outstandingEscrow -= amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _batch(uint64 batchId) private view returns (Batch storage b) {
        if (batchId == 0 || batchId > batchCount) revert UnknownBatch();
        return _batches[batchId];
    }

    function _orders(uint64 batchId, uint256 count)
        private
        view
        returns (IStylusClearingEngine.IntentOrder[] memory orders)
    {
        orders = new IStylusClearingEngine.IntentOrder[](count);
        address[] storage traders = _traders[batchId];
        uint256 next;
        for (uint256 i; i < traders.length; ++i) {
            address trader = traders[i];
            Intent storage intent = intents[batchId][trader];
            if (intent.revealed) {
                orders[next++] =
                    IStylusClearingEngine.IntentOrder(trader, intent.isBuy, intent.amount, intent.limitPrice);
            }
        }
    }

    function _routeClear(address engine, uint64 batchId, IStylusClearingEngine.IntentOrder[] memory orders)
        private
        view
        returns (bool usedStylus, Result memory r)
    {
        if (engine == address(0) || orders.length == 0) return (false, r);
        bytes memory response = _staticcall(
            engine,
            abi.encodeCall(IStylusClearingEngine.clearBatch, (batchId, orders)),
            CLEAR_GAS,
            192 + 128 * MAX_ORDERS
        );
        if (response.length == 0) return (false, r);
        // Canonical ABI layout: four scalars, offset 160, array length, then 4 words per row.
        if (response.length < 192 || _word(response, 128) != 160) revert InvalidEngineResponse();
        uint256 count = _word(response, 160);
        if (count > MAX_ORDERS || response.length != 192 + 128 * count) revert InvalidEngineResponse();
        (r.price, r.volume, r.cleared, r.refunded, r.settlements) =
            abi.decode(response, (uint128, uint128, uint128, uint128, IStylusClearingEngine.Settlement[]));
        if (count == 0 && (r.price | r.volume | r.cleared | r.refunded) == 0) return (false, r);
        return (true, r);
    }

    /// @dev Bound forwarded gas and copy only successful responses of a bounded size.
    function _staticcall(address target, bytes memory input, uint256 gasCap, uint256 maxOutput)
        private
        view
        returns (bytes memory output)
    {
        // Reserve enough for EIP-150 and call overhead so a caller cannot force fallback
        // by providing just enough gas to finish in Solidity but too little for the engine.
        if (gasleft() < gasCap + gasCap / 63 + 50_000) revert InsufficientBridgeGas();
        bool ok;
        uint256 size;
        assembly ("memory-safe") {
            ok := staticcall(gasCap, target, add(input, 32), mload(input), 0, 0)
            size := returndatasize()
        }
        if (!ok) return new bytes(0);
        if (size > maxOutput) revert InvalidEngineResponse();
        output = new bytes(size);
        assembly ("memory-safe") {
            returndatacopy(add(output, 32), 0, size)
        }
    }

    function _word(bytes memory data, uint256 offset) private pure returns (uint256 word) {
        assembly ("memory-safe") {
            word := mload(add(add(data, 32), offset))
        }
    }

    function _recordSettlements(uint64 batchId, Batch storage b, Result memory r) private {
        if (r.settlements.length != b.revealedCount || uint256(r.cleared) + r.refunded != b.totalRevealed) {
            revert InvalidSettlement();
        }
        uint256 seen;
        uint256 buyFilled;
        uint256 sellFilled;
        for (uint256 i; i < r.settlements.length; ++i) {
            IStylusClearingEngine.Settlement memory s = r.settlements[i];
            Intent storage intent = intents[batchId][s.trader];
            if (!intent.revealed) revert InvalidSettlement();
            uint256 bit = uint256(1) << (intent.commitIndex - 1);
            if (seen & bit != 0) revert InvalidSettlement();
            seen |= bit;
            if (
                uint256(s.filled) + s.refunded != intent.amount || s.payout != s.filled
                    || (s.filled != 0 && !_eligible(intent.isBuy, intent.limitPrice, r.price))
            ) revert InvalidSettlement();
            if (intent.isBuy) buyFilled += s.filled;
            else sellFilled += s.filled;
            intent.filled = s.filled;
            intent.claimable = s.payout + s.refunded;
        }
        // The per-order sum and distinct membership also imply the declared refund total.
        if (buyFilled != r.volume || sellFilled != r.volume || buyFilled + sellFilled != r.cleared) {
            revert InvalidSettlement();
        }
        if (r.volume == 0 && r.price != 0) revert InvalidSettlement();
    }

    function _eligible(bool isBuy, uint128 limit, uint128 price) private pure returns (bool) {
        return isBuy ? limit >= price : limit <= price;
    }

    function _clearLocally(IStylusClearingEngine.IntentOrder[] memory orders, uint128 totalRevealed)
        private
        pure
        returns (Result memory r)
    {
        uint256 demand;
        uint256 supply;
        // Pick the candidate with most one-sided volume; break ties by lowest price.
        for (uint256 i; i < orders.length; ++i) {
            uint128 candidate = orders[i].limitPrice;
            (uint256 buys, uint256 sells) = _liquidity(orders, candidate);
            uint128 volume = uint128(buys < sells ? buys : sells);
            if (volume > r.volume || (volume != 0 && volume == r.volume && candidate < r.price)) {
                (r.price, r.volume, demand, supply) = (candidate, volume, buys, sells);
            }
        }
        r.cleared = r.volume * 2;
        r.refunded = totalRevealed - r.cleared;
        r.settlements = new IStylusClearingEngine.Settlement[](orders.length);
        uint256[] memory remainders = new uint256[](orders.length);
        uint256 allocatedOnLongSide;
        for (uint256 i; i < orders.length; ++i) {
            IStylusClearingEngine.IntentOrder memory order = orders[i];
            uint128 fill;
            if (r.volume != 0 && _eligible(order.isBuy, order.limitPrice, r.price)) {
                uint256 sideTotal = order.isBuy ? demand : supply;
                if (sideTotal == r.volume) {
                    fill = order.amount;
                } else {
                    // Both factors are bounded by the uint128 aggregate escrow cap.
                    uint256 numerator = uint256(order.amount) * r.volume;
                    fill = uint128(numerator / sideTotal);
                    remainders[i] = numerator % sideTotal;
                    allocatedOnLongSide += fill;
                }
            }
            r.settlements[i] = IStylusClearingEngine.Settlement(order.trader, fill, order.amount - fill, fill);
        }
        if (r.volume != 0 && demand != supply) {
            _allocateDust(r.settlements, remainders, r.volume - allocatedOnLongSide);
        }
    }

    function _allocateDust(
        IStylusClearingEngine.Settlement[] memory rows,
        uint256[] memory remainders,
        uint256 leftover
    ) private pure {
        // Largest fractional remainder first; ties follow commit order. Only the
        // oversubscribed side has nonzero remainders, so all denominators are equal.
        for (uint256 k; k < leftover; ++k) {
            uint256 winner;
            uint256 best;
            for (uint256 i; i < remainders.length; ++i) {
                if (remainders[i] > best) {
                    best = remainders[i];
                    winner = i;
                }
            }
            assert(best != 0);
            remainders[winner] = 0;
            ++rows[winner].filled;
            --rows[winner].refunded;
            ++rows[winner].payout;
        }
    }

    function _liquidity(IStylusClearingEngine.IntentOrder[] memory orders, uint128 price)
        private
        pure
        returns (uint256 buys, uint256 sells)
    {
        for (uint256 i; i < orders.length; ++i) {
            IStylusClearingEngine.IntentOrder memory order = orders[i];
            if (_eligible(order.isBuy, order.limitPrice, price)) {
                if (order.isBuy) buys += order.amount;
                else sells += order.amount;
            }
        }
    }
}
