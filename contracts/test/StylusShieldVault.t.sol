// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TestBase} from "./TestBase.sol";
import {
    IStylusClearingEngine,
    IPositionalStylusClearingEngine,
    StylusClearingEngineAdapter
} from "../src/IStylusClearingEngine.sol";
import {StylusShieldVault} from "../src/StylusShieldVault.sol";

contract MockStylusClearingEngine is IStylusClearingEngine {
    enum Mode {
        Valid,
        RevertCall,
        EmptyData,
        EmptyRows,
        FalseVerification,
        PermissiveVerification,
        BadTotals,
        BadRow,
        BadPayout,
        DuplicateRow,
        Malformed
    }

    Mode private immutable _mode;
    error Unavailable();

    constructor(Mode mode) {
        _mode = mode;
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
        if (_mode == Mode.RevertCall) revert Unavailable();
        if (_mode == Mode.EmptyData) {
            assembly ("memory-safe") { return(0, 0) }
        }
        if (_mode == Mode.FalseVerification) return false;
        if (_mode == Mode.PermissiveVerification) return true;
        return commitment == keccak256(abi.encode(trader, batchId, isBuy, amount, limitPrice, salt));
    }

    function clearBatch(uint64, IntentOrder[] calldata orders)
        external
        view
        returns (uint128, uint128, uint128, uint128, Settlement[] memory rows)
    {
        if (_mode == Mode.RevertCall) revert Unavailable();
        if (_mode == Mode.EmptyData) {
            assembly ("memory-safe") { return(0, 0) }
        }
        if (_mode == Mode.Malformed) {
            assembly ("memory-safe") {
                mstore(0, 1)
                return(0, 32)
            }
        }
        if (_mode == Mode.EmptyRows) return (0, 0, 0, 0, new Settlement[](0));
        require(orders.length == 2 && orders[0].isBuy && !orders[1].isBuy, "test fixture");
        uint128 volume = orders[0].amount < orders[1].amount ? orders[0].amount : orders[1].amount;
        uint128 refund = orders[0].amount + orders[1].amount - 2 * volume;
        // Deliberately differs from Solidity's lowest-tie price and reverses row order.
        rows = new Settlement[](2);
        rows[0] = Settlement(orders[1].trader, volume, orders[1].amount - volume, volume);
        rows[1] = Settlement(orders[0].trader, volume, orders[0].amount - volume, volume);
        if (_mode == Mode.BadTotals) ++refund;
        if (_mode == Mode.BadRow) ++rows[0].refunded;
        if (_mode == Mode.BadPayout) {
            --rows[0].payout;
            ++rows[1].payout;
        }
        if (_mode == Mode.DuplicateRow) rows[1] = rows[0];
        return (orders[0].limitPrice, volume, 2 * volume, refund, rows);
    }
}

contract MockPositionalStylusEngine is IPositionalStylusClearingEngine {
    function clearBatch(Order[] calldata orders)
        external
        pure
        returns (uint128, uint128, uint128, uint128, OrderSettlement[] memory rows)
    {
        require(orders.length == 2 && orders[0].isBuy && !orders[1].isBuy, "expected positions");
        require(orders[0].limitPrice == 9 && orders[1].limitPrice == 6, "expected limits");
        require(orders[0].amount == 7 && orders[1].amount == 5, "expected amounts");
        rows = new OrderSettlement[](2);
        rows[0] = OrderSettlement(5, 2);
        rows[1] = OrderSettlement(5, 0);
        return (8, 5, 10, 2, rows); // Distinguishes adapter use from fallback.
    }

    function verifyCommitment(
        bytes32 hash,
        address trader,
        uint64 id,
        bool buy,
        uint128 amount,
        uint128 price,
        bytes32 salt
    ) external pure returns (bool) {
        return hash == keccak256(abi.encode(trader, id, buy, amount, price, salt));
    }
}

/// @dev A legitimate claimant that checks what a nested callback observes.
contract CallbackClaimant {
    StylusShieldVault private immutable _vault;
    uint64 private _batchId;
    bool public rejectPayment;
    bool public sawReentrancyGuard;
    bool public sawWithdrawalEffects;
    uint256 public callbacks;

    constructor(StylusShieldVault vault) {
        _vault = vault;
    }

    function commit(uint64 batchId, bytes32 salt) external payable {
        _batchId = batchId;
        _vault.commitIntent{value: msg.value}(
            batchId, _vault.commitmentFor(address(this), batchId, true, uint128(msg.value), 9, salt)
        );
    }

    function reveal(uint128 amount, bytes32 salt) external {
        _vault.revealIntent(_batchId, true, amount, 9, salt);
    }

    function claim() external {
        _vault.claimSettlement(_batchId);
    }

    function setRejectPayment(bool reject) external {
        rejectPayment = reject;
    }

    receive() external payable {
        require(!rejectPayment, "receiver declined");
        ++callbacks;
        (,,,, uint128 claimable,,,, bool withdrawn) = _vault.intents(_batchId, address(this));
        sawWithdrawalEffects = withdrawn && claimable == 0 && _vault.batches(_batchId).outstandingEscrow == 0;
        try _vault.claimSettlement(_batchId) {
            revert("unexpected nested success");
        } catch (bytes memory reason) {
            sawReentrancyGuard = bytes4(reason) == StylusShieldVault.ReentrantCall.selector;
        }
    }
}

abstract contract VaultTestFixture is TestBase {
    StylusShieldVault internal vault;
    uint64 internal batchId;
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant CAROL = address(0xCA401);
    address internal constant DAVE = address(0xDA7E);
    bytes32 internal constant SALT = bytes32(uint256(123456));

    function setUp() public {
        vault = new StylusShieldVault();
        batchId = vault.createBatch(10, 20);
    }

    function _assertProRata(uint256 fill, uint256 amount, uint256 volume, uint256 total) internal pure {
        uint256 numerator = amount * volume;
        uint256 floor = numerator / total;
        assertGe(fill, floor);
        assertLe(fill, floor + (numerator % total == 0 ? 0 : 1));
        assertLe(fill, amount);
    }

    function _positive(uint128 amount) internal pure returns (uint128) {
        return (amount >> 3) + 1;
    }

    function _assertConservation(uint256 escrow) internal view {
        StylusShieldVault.Batch memory b = vault.batches(batchId);
        assertEq(b.totalEscrowed, escrow);
        assertEq(uint256(b.totalCleared) + b.totalRefunded, escrow);
        assertEq(b.outstandingEscrow, address(vault).balance);
    }

    function _rejectResult(MockStylusClearingEngine.Mode mode) internal {
        _useEngine(mode);
        _pair();
        _closeReveal();
        vm.expectRevert(StylusShieldVault.InvalidSettlement.selector);
        vault.settleBatch(batchId);
        assertFalse(vault.batches(batchId).cleared);
        assertEq(_fill(BOB), 0);
        assertEq(vault.batches(batchId).outstandingEscrow, 12);
    }

    function _checkPairFallback() internal {
        _pair();
        _settle();
        assertEq(vault.batches(batchId).clearingPrice, 6);
        assertEq(vault.batches(batchId).matchedVolume, 5);
        _assertConservation(12);
    }

    function _pair() internal {
        _commit(ALICE, true, 7, 9);
        _commit(BOB, false, 5, 6);
        _openReveal();
        _reveal(ALICE, true, 7, 9);
        _reveal(BOB, false, 5, 6);
    }

    function _useEngine(MockStylusClearingEngine.Mode mode) internal {
        vault.setStylusEngine(address(new MockStylusClearingEngine(mode)));
        batchId = vault.createBatch(10, 20);
    }

    function _fill(address trader) internal view returns (uint128 filled) {
        (,,, filled,,,,,) = vault.intents(batchId, trader);
    }

    function _commit(address trader, bool buy, uint128 amount, uint128 price) internal {
        vm.deal(trader, amount);
        bytes32 hash = vault.commitmentFor(trader, batchId, buy, amount, price, SALT);
        vm.prank(trader);
        vault.commitIntent{value: amount}(batchId, hash);
    }

    function _reveal(address trader, bool buy, uint128 amount, uint128 price) internal {
        vm.prank(trader);
        vault.revealIntent(batchId, buy, amount, price, SALT);
    }

    function _openReveal() internal {
        vm.warp(vault.batches(batchId).commitDeadline);
    }

    function _closeReveal() internal {
        vm.warp(vault.batches(batchId).revealDeadline);
    }

    function _settle() internal {
        _closeReveal();
        vault.settleBatch(batchId);
    }

    function _claim(address trader, uint128 amount) internal {
        uint256 beforeBalance = trader.balance;
        vm.prank(trader);
        vault.claimSettlement(batchId);
        assertEq(trader.balance - beforeBalance, amount);
    }

    function _cancel(address trader, uint128 amount) internal {
        uint256 beforeBalance = trader.balance;
        vm.prank(trader);
        vault.cancelExpiredIntent(batchId);
        assertEq(trader.balance - beforeBalance, amount);
    }
}

contract VaultLifecycleTest is VaultTestFixture {
    function testCommitRejectsZeroDuplicateAndUnknownBatch() public {
        vm.expectRevert(StylusShieldVault.UnknownBatch.selector);
        vault.commitIntent(0, SALT);
        vm.expectRevert(StylusShieldVault.InvalidDeposit.selector);
        vault.commitIntent(batchId, SALT);
        _commit(ALICE, true, 10, 9);
        vm.deal(ALICE, 1);
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.AlreadyCommitted.selector);
        vault.commitIntent{value: 1}(batchId, bytes32(0));
        assertEq(vault.batches(batchId).totalEscrowed, 10);
    }

    function testAggregateDepositCannotOverflow() public {
        _commit(ALICE, true, type(uint128).max, 9);
        vm.deal(BOB, 1);
        vm.prank(BOB);
        vm.expectRevert(StylusShieldVault.InvalidDeposit.selector);
        vault.commitIntent{value: 1}(batchId, SALT);
    }

    function testBoundedBatchCanClearAtCapacity() public {
        uint256 cap = vault.MAX_ORDERS();
        for (uint256 i; i < cap; ++i) {
            _commit(address(uint160(1000 + i)), i % 2 == 0, 1, uint128(i));
        }
        vm.deal(ALICE, 1);
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.BatchCapacity.selector);
        vault.commitIntent{value: 1}(batchId, SALT);
        _openReveal();
        for (uint256 i; i < cap; ++i) {
            _reveal(address(uint160(1000 + i)), i % 2 == 0, 1, uint128(i));
        }
        _settle();
        assertEq(vault.batches(batchId).matchedVolume, 16);
        _assertConservation(cap);
    }

    function testPhaseBoundaries() public {
        _commit(ALICE, true, 10, 9);
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.WrongPhase.selector);
        vault.revealIntent(batchId, true, 10, 9, SALT);
        _openReveal();
        vm.expectRevert(StylusShieldVault.WrongPhase.selector);
        vault.commitIntent(batchId, SALT);
        vm.expectRevert(StylusShieldVault.WrongPhase.selector);
        vault.settleBatch(batchId);
        _reveal(ALICE, true, 10, 9);
        _closeReveal();
        vm.prank(BOB);
        vm.expectRevert(StylusShieldVault.WrongPhase.selector);
        vault.revealIntent(batchId, true, 10, 9, SALT);
        vm.prank(BOB); // Clearing is permissionless.
        vault.settleBatch(batchId);
        vm.expectRevert(StylusShieldVault.WrongPhase.selector);
        vault.settleBatch(batchId);
        assertEq(uint256(vault.phase(batchId)), uint256(StylusShieldVault.Phase.Cleared));
    }

    function testCommitmentVerificationAndInvalidReveal() public {
        bytes32 hash = vault.commitmentFor(ALICE, batchId, true, 10, 9, SALT);
        assertTrue(hash == keccak256(abi.encode(ALICE, batchId, true, uint128(10), uint128(9), SALT)));
        assertTrue(hash != vault.commitmentFor(ALICE, batchId + 1, true, 10, 9, SALT));
        _commit(ALICE, true, 10, 9);
        _openReveal();
        vm.prank(BOB);
        vm.expectRevert(StylusShieldVault.NoIntent.selector);
        vault.revealIntent(batchId, true, 10, 9, SALT);
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.AmountMismatch.selector);
        vault.revealIntent(batchId, true, 11, 9, SALT);
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.InvalidCommitment.selector);
        vault.revealIntent(batchId, true, 10, 9, bytes32(0));
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.InvalidCommitment.selector);
        vault.revealIntent(batchId, false, 10, 9, SALT);
        _reveal(ALICE, true, 10, 9);
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.AlreadyRevealed.selector);
        vault.revealIntent(batchId, true, 10, 9, SALT);
    }
}

contract VaultSettlementTest is VaultTestFixture {
    function testProRataConservationAndExcludesOutOfMoneyOrder() public {
        _commit(ALICE, true, 4, 9);
        _commit(BOB, true, 3, 8);
        _commit(CAROL, false, 5, 6);
        _commit(DAVE, false, 4, 10);
        _openReveal();
        _reveal(BOB, true, 3, 8); // Allocation follows commit order, not reveal order.
        _reveal(DAVE, false, 4, 10);
        _reveal(CAROL, false, 5, 6);
        _reveal(ALICE, true, 4, 9);
        _settle();
        assertEq(vault.batches(batchId).clearingPrice, 6);
        assertEq(_fill(ALICE), 3);
        assertEq(_fill(BOB), 2);
        assertEq(_fill(CAROL), 5);
        assertEq(_fill(DAVE), 0);
        assertEq(vault.batches(batchId).totalRefunded, 6);
        _assertConservation(16);
    }

    function testUnrevealedRefundBeforeAndAfterClearing() public {
        _commit(CAROL, true, 4, 9);
        _commit(DAVE, false, 6, 6);
        _pair();
        vm.prank(CAROL);
        vm.expectRevert(StylusShieldVault.WrongPhase.selector);
        vault.cancelExpiredIntent(batchId);
        _closeReveal();
        _cancel(CAROL, 4);
        vault.settleBatch(batchId);
        _assertConservation(22);
        assertEq(vault.batches(batchId).totalRefunded, 12);
        assertEq(vault.batches(batchId).outstandingEscrow, 18);
        _cancel(DAVE, 6);
        vm.prank(CAROL);
        vm.expectRevert(StylusShieldVault.AlreadyWithdrawn.selector);
        vault.cancelExpiredIntent(batchId);
        vm.prank(DAVE);
        vm.expectRevert(StylusShieldVault.NoIntent.selector);
        vault.claimSettlement(batchId);
        _claim(ALICE, 7);
        _claim(BOB, 5);
        assertEq(vault.batches(batchId).outstandingEscrow, 0);
        assertEq(address(vault).balance, 0);
    }

    function testCancelRevealedIntentOnlyAfterExpiration() public {
        _pair();
        _closeReveal();
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.WrongPhase.selector);
        vault.cancelExpiredIntent(batchId);
        vm.warp(vault.batches(batchId).settleDeadline);
        assertEq(uint256(vault.phase(batchId)), uint256(StylusShieldVault.Phase.Expired));
        vm.expectRevert(StylusShieldVault.WrongPhase.selector);
        vault.settleBatch(batchId);
        _cancel(ALICE, 7);
        _cancel(BOB, 5);
        assertEq(vault.batches(batchId).outstandingEscrow, 0);
        assertEq(address(vault).balance, 0);
    }

    function testDoubleClaimReverts() public {
        _pair();
        _settle();
        _claim(ALICE, 7);
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.AlreadyWithdrawn.selector);
        vault.claimSettlement(batchId);
        assertEq(address(vault).balance, 5);
    }

    function testClaimGuardsCallbackAndPreservesRetryOnFailedTransfer() public {
        CallbackClaimant receiver = new CallbackClaimant(vault);
        vm.deal(address(this), 7);
        receiver.commit{value: 7}(batchId, SALT);
        _openReveal();
        receiver.reveal(7, SALT);
        _settle();
        receiver.setRejectPayment(true);
        vm.expectRevert(StylusShieldVault.TransferFailed.selector);
        receiver.claim();
        assertEq(vault.batches(batchId).outstandingEscrow, 7);
        receiver.setRejectPayment(false);
        receiver.claim();
        assertTrue(receiver.sawReentrancyGuard());
        assertTrue(receiver.sawWithdrawalEffects());
        assertEq(receiver.callbacks(), 1);
        assertEq(address(receiver).balance, 7);
        assertEq(address(vault).balance, 0);
    }

    function testNoRevealsStillAccountsForEscrow() public {
        _commit(ALICE, true, 10, 9);
        _settle();
        assertEq(vault.batches(batchId).matchedVolume, 0);
        assertEq(vault.batches(batchId).totalRefunded, 10);
        _assertConservation(10);
        _cancel(ALICE, 10);
        assertEq(address(vault).balance, 0);
    }

    function testClaimsAreIsolatedAcrossBatches() public {
        uint64 first = batchId;
        _commit(ALICE, true, 12, 9);
        uint64 second = vault.createBatch(10, 20);
        batchId = second;
        _commit(ALICE, false, 5, 3);
        _openReveal();
        _reveal(ALICE, false, 5, 3);
        batchId = first;
        _reveal(ALICE, true, 12, 9);
        _settle();
        _claim(ALICE, 12);
        assertEq(vault.batches(second).outstandingEscrow, 5);
        assertEq(address(vault).balance, 5);
        batchId = second;
        _settle();
        _claim(ALICE, 5);
        assertEq(address(vault).balance, 0);
    }

    function testClearsAtExactAggregateEscrowLimit() public {
        uint128 half = type(uint128).max / 2;
        _commit(ALICE, true, half + 1, 9);
        _commit(BOB, false, half, 6);
        _openReveal();
        _reveal(ALICE, true, half + 1, 9);
        _reveal(BOB, false, half, 6);
        _settle();
        assertEq(_fill(ALICE), half);
        assertEq(_fill(BOB), half);
        assertEq(vault.batches(batchId).totalRefunded, 1);
        _assertConservation(type(uint128).max);
    }
}

contract VaultBridgeTest is VaultTestFixture {
    function testAdminAndBatchPinning() public {
        address engine = address(new MockStylusClearingEngine(MockStylusClearingEngine.Mode.Valid));
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.Unauthorized.selector);
        vault.setStylusEngine(engine);
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.Unauthorized.selector);
        vault.createBatch(1, 1);
        vm.expectRevert(StylusShieldVault.InvalidDuration.selector);
        vault.createBatch(0, 20);
        vm.expectRevert(StylusShieldVault.InvalidDuration.selector);
        vault.createBatch(type(uint64).max, 20);
        vault.setStylusEngine(engine);
        uint64 next = vault.createBatch(10, 20);
        vault.setStylusEngine(address(0));
        assertEq(vault.batches(batchId).engine, address(0));
        assertEq(vault.batches(next).engine, engine);
        assertEq(vault.batches(vault.createBatch(10, 20)).engine, address(0));
    }

    function testStylusBridgeUsesVerifiedEnginePrice() public {
        _useEngine(MockStylusClearingEngine.Mode.Valid);
        _pair();
        _settle();
        StylusShieldVault.Batch memory b = vault.batches(batchId);
        assertEq(b.clearingPrice, 9);
        assertEq(b.matchedVolume, 5);
        assertEq(b.totalCleared, 10);
        assertEq(b.totalRefunded, 2);
        assertEq(_fill(ALICE), 5);
        assertEq(_fill(BOB), 5);
        _claim(ALICE, 7);
        _claim(BOB, 5);
        assertEq(address(vault).balance, 0);
    }

    function testEngineVerificationRejectsFalse() public {
        _useEngine(MockStylusClearingEngine.Mode.FalseVerification);
        _commit(ALICE, true, 10, 9);
        _openReveal();
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.InvalidCommitment.selector);
        vault.revealIntent(batchId, true, 10, 9, SALT);
    }

    function testEngineTrueCannotOverrideLocalCommitmentCheck() public {
        _useEngine(MockStylusClearingEngine.Mode.PermissiveVerification);
        _commit(ALICE, true, 10, 9);
        _openReveal();
        vm.prank(ALICE);
        vm.expectRevert(StylusShieldVault.InvalidCommitment.selector);
        vault.revealIntent(batchId, true, 10, 8, SALT);
    }

    function testZeroEngineUniformPriceFallback() public {
        _checkPairFallback();
    }

    function testRevertingEngineFallsBack() public {
        _useEngine(MockStylusClearingEngine.Mode.RevertCall);
        _checkPairFallback();
    }

    function testEmptyReturndataFallsBack() public {
        _useEngine(MockStylusClearingEngine.Mode.EmptyData);
        _checkPairFallback();
    }

    function testEmptySettlementArrayFallsBack() public {
        _useEngine(MockStylusClearingEngine.Mode.EmptyRows);
        _checkPairFallback();
    }

    function testRejectsInvalidEngineTotals() public {
        _rejectResult(MockStylusClearingEngine.Mode.BadTotals);
    }

    function testRejectsInvalidEngineRow() public {
        _rejectResult(MockStylusClearingEngine.Mode.BadRow);
    }

    function testRejectsRedistributedPayouts() public {
        _rejectResult(MockStylusClearingEngine.Mode.BadPayout);
    }

    function testRejectsDuplicateEngineRow() public {
        _rejectResult(MockStylusClearingEngine.Mode.DuplicateRow);
    }

    function testRejectsMalformedNonemptyReturn() public {
        _useEngine(MockStylusClearingEngine.Mode.Malformed);
        _pair();
        _closeReveal();
        vm.expectRevert(StylusShieldVault.InvalidEngineResponse.selector);
        vault.settleBatch(batchId);
        assertFalse(vault.batches(batchId).cleared);
    }
}

contract VaultPositionalEngineTest is VaultTestFixture {
    function testPositionalEngineAdapterAndRustAbi() public {
        assertEq(uint32(IPositionalStylusClearingEngine.clearBatch.selector), 0xa0a931f0);
        assertEq(uint32(IStylusClearingEngine.verifyCommitment.selector), 0x67dcc626);
        // Reference commitment from the Rust engine's ABI test.
        bytes32 digest = vault.commitmentFor(
            0x1111111111111111111111111111111111111111,
            42,
            true,
            1 ether,
            2.5 ether,
            0x2222222222222222222222222222222222222222222222222222222222222222
        );
        assertTrue(digest == 0x4093164b17369d8df4f25db7f8c499fdc3335a0a27bba3edc6b336258ee02a4a);
        MockPositionalStylusEngine engine = new MockPositionalStylusEngine();
        StylusClearingEngineAdapter adapter = new StylusClearingEngineAdapter(address(engine));
        vault.setStylusEngine(address(adapter));
        batchId = vault.createBatch(10, 20);
        _pair();
        _settle();
        assertEq(vault.batches(batchId).clearingPrice, 8);
        assertEq(_fill(ALICE), 5);
        assertEq(_fill(BOB), 5);
        _assertConservation(12);
    }
}

contract VaultFuzzTest is VaultTestFixture {
    function testFuzz_Conservation(uint128 a, uint128 b, uint128 c, uint128 bid, uint128 ask, bool earlyCancel) public {
        a = _positive(a);
        b = _positive(b);
        c = _positive(c);
        _commit(ALICE, true, a, bid);
        _commit(BOB, false, b, ask);
        _commit(CAROL, false, c, ask);
        _openReveal();
        _reveal(ALICE, true, a, bid);
        _reveal(BOB, false, b, ask);
        _closeReveal();
        if (earlyCancel) _cancel(CAROL, c);
        vault.settleBatch(batchId);
        _assertConservation(uint256(a) + b + c);
        uint256 expected = bid >= ask ? (a < b ? a : b) : 0;
        assertEq(vault.batches(batchId).matchedVolume, expected);
        assertEq(_fill(ALICE), expected);
        assertEq(_fill(BOB), expected);
        if (!earlyCancel) _cancel(CAROL, c);
        assertEq(address(vault).balance, uint256(a) + b);
    }

    function testFuzz_CommitRevealSettleClaim(uint128 a, uint128 b, uint128 price, bytes32 salt) public {
        a = _positive(a);
        b = _positive(b);
        vm.deal(ALICE, a);
        bytes32 hash = vault.commitmentFor(ALICE, batchId, true, a, price, salt);
        vm.prank(ALICE);
        vault.commitIntent{value: a}(batchId, hash);
        _commit(BOB, false, b, price);
        _openReveal();
        vm.prank(ALICE);
        vault.revealIntent(batchId, true, a, price, salt);
        _reveal(BOB, false, b, price);
        _settle();
        assertGt(vault.batches(batchId).matchedVolume, 0);
        assertEq(vault.batches(batchId).clearingPrice, price);
        _claim(BOB, b);
        _claim(ALICE, a);
        assertEq(vault.batches(batchId).outstandingEscrow, 0);
        assertEq(address(vault).balance, 0);
    }

    function testFuzz_ProRataBounds(uint128 a, uint128 b, uint128 sellAmount) public {
        a = _positive(a);
        b = _positive(b);
        uint256 demand = uint256(a) + b;
        sellAmount = uint128(1 + uint256(sellAmount) % demand);
        _commit(ALICE, true, a, 9);
        _commit(BOB, true, b, 8);
        _commit(CAROL, false, sellAmount, 6);
        _openReveal();
        _reveal(ALICE, true, a, 9);
        _reveal(BOB, true, b, 8);
        _reveal(CAROL, false, sellAmount, 6);
        _settle();
        uint256 fillA = _fill(ALICE);
        uint256 fillB = _fill(BOB);
        assertEq(fillA + fillB, sellAmount);
        assertEq(_fill(CAROL), sellAmount);
        _assertProRata(fillA, a, sellAmount, demand);
        _assertProRata(fillB, b, sellAmount, demand);
        _assertConservation(demand + sellAmount);
    }
}
