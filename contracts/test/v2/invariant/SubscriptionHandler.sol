// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PaywallSubscription} from "../../../src/v2/PaywallSubscription.sol";

/// @notice USDC stand-in that logs every transferFrom, so tests can see exactly
///         who moved how much, from whom, to whom.
contract RecordingUsdc {
    struct Transfer {
        address spender;
        address from;
        address to;
        uint256 amount;
    }

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;
    Transfer[] internal _log;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed < amount || balanceOf[from] < amount) return false;
        allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        _log.push(Transfer(msg.sender, from, to, amount));
        return true;
    }

    function logLength() external view returns (uint256) {
        return _log.length;
    }

    function logAt(uint256 i) external view returns (Transfer memory) {
        return _log[i];
    }
}

/// @notice Drives PaywallSubscription with random but realistic actions from
///         readers, writers, keepers, owners and strangers, and checks every
///         money movement against a ghost model as it happens. Each broken rule
///         bumps a counter; the invariant test asserts every counter stays 0.
contract SubscriptionHandler is Test {
    uint256 internal constant PERIOD = 30 days;
    uint256 internal constant RENEW_EARLY = 1 days;
    uint256 internal constant GRACE = 3 days;
    uint256 internal constant MAX_PRICE = 2_000e6; // $2,000 / month
    uint256 internal constant READER_FUNDS = 10_000_000e6;

    PaywallSubscription public immutable sub;
    RecordingUsdc public immutable usdc;

    address[] internal _readers;
    address[] internal _writers;
    address[] internal _keeperPool;
    address[] internal _ownerPool;
    address public immutable stranger = makeAddr("stranger");

    address public ghostKeeper;
    address public ghostOwner;
    address public ghostPendingOwner;

    struct Ghost {
        uint64 expiresAt;
        uint96 maxPrice;
        bool canceled;
        uint256 charges;
        uint256 paid;
    }

    mapping(address => mapping(address => Ghost)) internal _ghost; // writer => reader
    mapping(address => uint256) public ghostPaidBy;
    mapping(address => uint256) public ghostReceivedBy;
    uint256 public ghostTotalCharged;

    // Rule breaks. All must stay 0.
    uint256 public chargedAboveReaderMax;
    uint256 public chargedOtherThanPlanPrice;
    uint256 public renewedOutsideWindow;
    uint256 public fundsToWrongParty;
    uint256 public chargedAfterCancel;
    uint256 public unauthorizedRenewal;
    uint256 public doubleSubscribeCharge;
    uint256 public wrongNewExpiry;
    uint256 public unexpectedTransferCount;
    uint256 public nonOwnerChangedKeeper;
    uint256 public nonOwnerChangedOwner;
    uint256 public validRenewalReverted;
    uint256 public validCancelReverted;

    // Coverage counters, so a run that never reaches the interesting paths is visible.
    mapping(bytes32 => uint256) public calls;

    constructor(PaywallSubscription sub_, RecordingUsdc usdc_, address owner_, address keeper_) {
        sub = sub_;
        usdc = usdc_;
        ghostOwner = owner_;
        ghostKeeper = keeper_;

        for (uint256 i; i < 3; ++i) {
            address r = makeAddr(string.concat("reader", vm.toString(i)));
            _readers.push(r);
            usdc.mint(r, READER_FUNDS);
            vm.prank(r);
            usdc.approve(address(sub), 12 * MAX_PRICE);
            _writers.push(makeAddr(string.concat("writer", vm.toString(i))));
        }
        _keeperPool.push(keeper_);
        _keeperPool.push(makeAddr("keeper2"));
        _keeperPool.push(address(0));
        _ownerPool.push(owner_);
        _ownerPool.push(makeAddr("owner2"));
        _ownerPool.push(stranger);
    }

    // ---------------------------------------------------------------- views

    function readers() external view returns (address[] memory) {
        return _readers;
    }

    function writers() external view returns (address[] memory) {
        return _writers;
    }

    function keeperPool() external view returns (address[] memory) {
        return _keeperPool;
    }

    function ownerPool() external view returns (address[] memory) {
        return _ownerPool;
    }

    function ghost(address writer, address reader) external view returns (Ghost memory) {
        return _ghost[writer][reader];
    }

    // -------------------------------------------------------------- helpers

    function _reader(uint256 seed) internal view returns (address) {
        return _readers[seed % _readers.length];
    }

    function _writer(uint256 seed) internal view returns (address) {
        return _writers[seed % _writers.length];
    }

    function _price(uint256 seed) internal pure returns (uint256) {
        // One in eight picks is 0 (plan off / cap of zero); otherwise $0.000001 .. $2,000.
        if (seed % 8 == 0) return 0;
        return bound(seed, 1, MAX_PRICE);
    }

    /// Checks the transfers a call made. `expected` is 0 or 1 transfers of
    /// `amount` from `from` to `to`, made by the subscription contract.
    function _checkTransfers(uint256 logBefore, bool expectOne, address from, address to, uint256 amount) internal {
        uint256 n = usdc.logLength() - logBefore;
        if (n != (expectOne ? 1 : 0)) {
            unexpectedTransferCount++;
            return;
        }
        if (!expectOne) return;
        RecordingUsdc.Transfer memory t = usdc.logAt(logBefore);
        if (t.spender != address(sub) || t.from != from || t.to != to) fundsToWrongParty++;
        if (t.amount != amount) chargedOtherThanPlanPrice++;
    }

    function _record(address reader, address writer, uint256 amount) internal {
        Ghost storage g = _ghost[writer][reader];
        g.charges++;
        g.paid += amount;
        ghostPaidBy[reader] += amount;
        ghostReceivedBy[writer] += amount;
        ghostTotalCharged += amount;
    }

    // -------------------------------------------------------------- actions

    function setPlan(uint256 writerSeed, uint256 priceSeed) external {
        address writer = _writer(writerSeed);
        uint256 price = _price(priceSeed);
        uint256 logBefore = usdc.logLength();
        vm.prank(writer);
        sub.setPlan(price);
        _checkTransfers(logBefore, false, address(0), address(0), 0);
        calls["setPlan"]++;
    }

    function subscribe(uint256 readerSeed, uint256 writerSeed, uint256 maxSeed) external {
        address reader = _reader(readerSeed);
        address writer = _writer(writerSeed);
        uint256 maxPrice = _price(maxSeed);
        (uint256 planPrice, bool offered) = sub.getPlan(writer);
        bool wasActive = _ghost[writer][reader].expiresAt > block.timestamp;
        uint256 logBefore = usdc.logLength();

        vm.prank(reader);
        try sub.subscribe(writer, maxPrice) {
            calls["subscribe.ok"]++;
            if (wasActive) doubleSubscribeCharge++;
            if (!offered || planPrice > maxPrice) chargedAboveReaderMax++;
            _checkTransfers(logBefore, true, reader, writer, planPrice);
            Ghost storage g = _ghost[writer][reader];
            g.expiresAt = uint64(block.timestamp + PERIOD);
            g.maxPrice = uint96(maxPrice);
            g.canceled = false;
            _record(reader, writer, planPrice);
        } catch {
            calls["subscribe.revert"]++;
            _checkTransfers(logBefore, false, address(0), address(0), 0);
        }
    }

    /// Anyone in the cast tries to renew: the reader, the writer, the current
    /// keeper, a past or future keeper, an owner, a stranger, or address(0).
    function renew(uint256 callerSeed, uint256 readerSeed, uint256 writerSeed) external {
        address reader = _reader(readerSeed);
        address writer = _writer(writerSeed);
        address caller;
        uint256 pick = callerSeed % 8;
        if (pick < 3) caller = ghostKeeper; // most renewals come from the keeper
        else if (pick == 3) caller = reader;
        else if (pick == 4) caller = writer;
        else if (pick == 5) caller = _keeperPool[(callerSeed / 8) % _keeperPool.length];
        else if (pick == 6) caller = _ownerPool[(callerSeed / 8) % _ownerPool.length];
        else caller = stranger;

        Ghost memory g = _ghost[writer][reader];
        (uint256 planPrice, bool offered) = sub.getPlan(writer);
        bool authorized = caller == reader || (caller == ghostKeeper && ghostKeeper != address(0));
        bool inWindow = block.timestamp + RENEW_EARLY >= g.expiresAt && block.timestamp <= uint256(g.expiresAt) + GRACE;
        uint256 logBefore = usdc.logLength();

        vm.prank(caller);
        try sub.renew(writer, reader) {
            calls["renew.ok"]++;
            if (!authorized) unauthorizedRenewal++;
            if (g.expiresAt == 0 || g.canceled) chargedAfterCancel++;
            if (!inWindow) renewedOutsideWindow++;
            if (!offered || planPrice > g.maxPrice) chargedAboveReaderMax++;
            _checkTransfers(logBefore, true, reader, writer, planPrice);

            uint256 base = block.timestamp > g.expiresAt ? block.timestamp : g.expiresAt;
            (uint64 newExpiry,,) = sub.subs(writer, reader);
            if (newExpiry != base + PERIOD) wrongNewExpiry++;
            _ghost[writer][reader].expiresAt = newExpiry;
            _record(reader, writer, planPrice);
        } catch {
            calls["renew.revert"]++;
            _checkTransfers(logBefore, false, address(0), address(0), 0);
            bool funded = usdc.allowance(reader, address(sub)) >= planPrice && usdc.balanceOf(reader) >= planPrice;
            if (
                authorized && g.expiresAt != 0 && !g.canceled && inWindow && offered && planPrice <= g.maxPrice
                    && funded
            ) validRenewalReverted++;
        }
    }

    function cancel(uint256 readerSeed, uint256 writerSeed) external {
        address reader = _reader(readerSeed);
        address writer = _writer(writerSeed);
        Ghost memory g = _ghost[writer][reader];
        uint256 logBefore = usdc.logLength();

        vm.prank(reader);
        try sub.cancel(writer) {
            calls["cancel.ok"]++;
            _ghost[writer][reader].canceled = true;
        } catch {
            calls["cancel.revert"]++;
            if (g.expiresAt != 0 && !g.canceled) validCancelReverted++;
        }
        _checkTransfers(logBefore, false, address(0), address(0), 0);
    }

    /// A writer, keeper or stranger calling setMaxPrice only touches their own
    /// (empty) row, never a reader's cap.
    function setMaxPrice(uint256 callerSeed, uint256 readerSeed, uint256 writerSeed, uint256 maxSeed) external {
        address reader = _reader(readerSeed);
        address writer = _writer(writerSeed);
        uint256 maxPrice = _price(maxSeed);
        uint256 pick = callerSeed % 4;
        address caller = pick < 2 ? reader : pick == 2 ? writer : (callerSeed / 4) % 2 == 0 ? ghostKeeper : stranger;
        uint256 logBefore = usdc.logLength();

        vm.prank(caller);
        try sub.setMaxPrice(writer, maxPrice) {
            calls["setMaxPrice.ok"]++;
            if (caller == reader) _ghost[writer][reader].maxPrice = uint96(maxPrice);
        } catch {
            calls["setMaxPrice.revert"]++;
        }
        _checkTransfers(logBefore, false, address(0), address(0), 0);
    }

    function approve(uint256 readerSeed, uint256 monthsSeed) external {
        address reader = _reader(readerSeed);
        // 0 to 12 months of the largest plan, or a 1-unit-short allowance.
        uint256 amount = bound(monthsSeed, 0, 12) * MAX_PRICE;
        if (monthsSeed % 5 == 0 && amount > 0) amount -= 1;
        vm.prank(reader);
        usdc.approve(address(sub), amount);
        calls["approve"]++;
    }

    function setKeeper(uint256 callerSeed, uint256 keeperSeed) external {
        address caller = _ownerPool[callerSeed % _ownerPool.length];
        address newKeeper = _keeperPool[keeperSeed % _keeperPool.length];
        vm.prank(caller);
        try sub.setKeeper(newKeeper) {
            calls["setKeeper.ok"]++;
            if (caller != ghostOwner) nonOwnerChangedKeeper++;
            ghostKeeper = newKeeper;
        } catch {
            calls["setKeeper.revert"]++;
        }
    }

    function transferOwnership(uint256 callerSeed, uint256 newOwnerSeed) external {
        address caller = _ownerPool[callerSeed % _ownerPool.length];
        address next = _ownerPool[newOwnerSeed % 2]; // only hand off between the two real owners
        vm.prank(caller);
        try sub.transferOwnership(next) {
            calls["transferOwnership.ok"]++;
            if (caller != ghostOwner) nonOwnerChangedOwner++;
            ghostPendingOwner = next;
        } catch {
            calls["transferOwnership.revert"]++;
        }
    }

    function acceptOwnership(uint256 callerSeed) external {
        address caller = _ownerPool[callerSeed % _ownerPool.length];
        vm.prank(caller);
        try sub.acceptOwnership() {
            calls["acceptOwnership.ok"]++;
            if (caller != ghostPendingOwner || caller == address(0)) nonOwnerChangedOwner++;
            ghostOwner = caller;
            ghostPendingOwner = address(0);
        } catch {
            calls["acceptOwnership.revert"]++;
        }
    }

    function warp(uint256 secondsSeed) external {
        vm.warp(block.timestamp + bound(secondsSeed, 1, 45 days));
        calls["warp"]++;
    }

    /// Jump right next to an edge of one subscription's renew window, where
    /// off-by-one mistakes would show.
    function warpToEdge(uint256 readerSeed, uint256 writerSeed, uint256 edgeSeed) external {
        Ghost memory g = _ghost[_writer(writerSeed)][_reader(readerSeed)];
        if (g.expiresAt == 0) return;
        uint256 e = g.expiresAt;
        uint256[6] memory edges = [e - RENEW_EARLY - 1, e - RENEW_EARLY, e - 1, e, e + GRACE, e + GRACE + 1];
        uint256 target = edges[edgeSeed % edges.length];
        if (target > block.timestamp) {
            vm.warp(target);
            calls["warpToEdge"]++;
        }
    }
}
