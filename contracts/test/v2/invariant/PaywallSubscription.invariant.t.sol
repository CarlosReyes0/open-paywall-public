// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PaywallSubscription} from "../../../src/v2/PaywallSubscription.sol";
import {SubscriptionHandler, RecordingUsdc} from "./SubscriptionHandler.sol";

/// @notice Stateful fuzzing of PaywallSubscription. The handler runs long random
///         sequences of subscribe / renew / cancel / price changes / keeper and
///         owner swaps / time jumps; these invariants must hold after every step.
///
///         Depth and runs come from foundry.toml or FOUNDRY_INVARIANT_* env vars:
///         CI sets them on pull requests and much higher on the nightly run.
contract PaywallSubscriptionInvariantTest is Test {
    uint256 internal constant PERIOD = 30 days;
    uint256 internal constant RENEW_EARLY = 1 days;

    PaywallSubscription internal sub;
    RecordingUsdc internal usdc;
    SubscriptionHandler internal handler;
    uint256 internal mintedAtStart;

    function setUp() public {
        vm.warp(1_700_000_000);
        usdc = new RecordingUsdc();
        address owner = makeAddr("owner");
        address keeper = makeAddr("keeper");
        sub = new PaywallSubscription(address(usdc), owner, keeper);
        handler = new SubscriptionHandler(sub, usdc, owner, keeper);
        mintedAtStart = usdc.totalSupply();

        bytes4[] memory selectors = new bytes4[](12);
        selectors[0] = SubscriptionHandler.setPlan.selector;
        selectors[1] = SubscriptionHandler.subscribe.selector;
        selectors[2] = SubscriptionHandler.renew.selector;
        selectors[3] = SubscriptionHandler.renew.selector; // renew is the money path: weight it up
        selectors[4] = SubscriptionHandler.cancel.selector;
        selectors[5] = SubscriptionHandler.setMaxPrice.selector;
        selectors[6] = SubscriptionHandler.approve.selector;
        selectors[7] = SubscriptionHandler.setKeeper.selector;
        selectors[8] = SubscriptionHandler.transferOwnership.selector;
        selectors[9] = SubscriptionHandler.acceptOwnership.selector;
        selectors[10] = SubscriptionHandler.warp.selector;
        selectors[11] = SubscriptionHandler.warpToEdge.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// A charge is never larger than the cap the reader set, and is always the
    /// writer's current plan price (never more).
    function invariant_neverChargesAboveReaderCap() public view {
        assertEq(handler.chargedAboveReaderMax(), 0, "charged above reader cap");
        assertEq(handler.chargedOtherThanPlanPrice(), 0, "charged other than plan price");
    }

    /// Renewals only happen from 1 day before the period ends to 3 days after.
    function invariant_neverRenewsOutsideWindow() public view {
        assertEq(handler.renewedOutsideWindow(), 0, "renewed outside window");
        assertEq(handler.wrongNewExpiry(), 0, "renewal set wrong end date");
        assertEq(handler.doubleSubscribeCharge(), 0, "subscribe charged an active subscriber");
    }

    /// A reader is never paid up more than one period (plus the 1-day early
    /// renewal) ahead, however often renew is called.
    function invariant_neverPrepaidMoreThanOnePeriodAhead() public view {
        address[] memory readers = handler.readers();
        address[] memory writers = handler.writers();
        for (uint256 w; w < writers.length; ++w) {
            for (uint256 r; r < readers.length; ++r) {
                (uint64 expiresAt,,) = sub.subs(writers[w], readers[r]);
                assertLe(expiresAt, block.timestamp + PERIOD + RENEW_EARLY, "prepaid too far ahead");
            }
        }
    }

    /// Money only moves reader -> writer, through the contract, and the contract
    /// never keeps any.
    function invariant_fundsOnlyGoFromReaderToWriter() public view {
        assertEq(handler.fundsToWrongParty(), 0, "funds moved to or from the wrong party");
        assertEq(handler.unexpectedTransferCount(), 0, "unexpected transfer");
        assertEq(usdc.balanceOf(address(sub)), 0, "contract holds USDC");

        address[] memory keepers = handler.keeperPool();
        for (uint256 i; i < keepers.length; ++i) {
            assertEq(usdc.balanceOf(keepers[i]), 0, "keeper received USDC");
        }
        address[] memory owners = handler.ownerPool();
        for (uint256 i; i < owners.length; ++i) {
            assertEq(usdc.balanceOf(owners[i]), 0, "owner or stranger received USDC");
        }
    }

    /// Every reader and writer balance matches the charges the model expected.
    function invariant_balancesMatchCharges() public view {
        address[] memory readers = handler.readers();
        address[] memory writers = handler.writers();
        uint256 total;
        for (uint256 i; i < readers.length; ++i) {
            assertEq(
                usdc.balanceOf(readers[i]),
                mintedAtStart / readers.length - handler.ghostPaidBy(readers[i]),
                "reader balance off"
            );
        }
        for (uint256 i; i < writers.length; ++i) {
            assertEq(usdc.balanceOf(writers[i]), handler.ghostReceivedBy(writers[i]), "writer balance off");
            total += usdc.balanceOf(writers[i]);
        }
        assertEq(total, handler.ghostTotalCharged(), "total charged off");
        assertEq(usdc.totalSupply(), mintedAtStart, "supply changed");
    }

    /// After cancel, nothing more is charged until the reader subscribes again.
    function invariant_cancelStopsFutureCharges() public view {
        assertEq(handler.chargedAfterCancel(), 0, "charged after cancel");
        assertEq(handler.validCancelReverted(), 0, "reader could not cancel");
    }

    /// Only the reader or the current keeper can trigger a renewal, and keeper
    /// and owner changes only come from the current owner.
    function invariant_onlyReaderOrKeeperRenews() public view {
        assertEq(handler.unauthorizedRenewal(), 0, "renewal by someone other than reader or keeper");
        assertEq(handler.nonOwnerChangedKeeper(), 0, "non-owner changed keeper");
        assertEq(handler.nonOwnerChangedOwner(), 0, "non-owner changed owner");
        assertEq(sub.keeper(), handler.ghostKeeper(), "keeper drifted");
        assertEq(sub.owner(), handler.ghostOwner(), "owner drifted");
    }

    /// A renewal that meets every rule goes through (the keeper is never stuck).
    function invariant_validRenewalsSucceed() public view {
        assertEq(handler.validRenewalReverted(), 0, "valid renewal reverted");
    }

    /// On-chain state matches the model: end date, cap, cancel flag, and the
    /// active flag the server reads.
    function invariant_stateMatchesModel() public view {
        address[] memory readers = handler.readers();
        address[] memory writers = handler.writers();
        for (uint256 w; w < writers.length; ++w) {
            for (uint256 r; r < readers.length; ++r) {
                (uint64 expiresAt, uint96 maxPrice, bool canceled) = sub.subs(writers[w], readers[r]);
                SubscriptionHandler.Ghost memory g = handler.ghost(writers[w], readers[r]);
                assertEq(expiresAt, g.expiresAt, "end date drifted");
                assertEq(maxPrice, g.maxPrice, "cap drifted");
                assertEq(canceled, g.canceled, "cancel flag drifted");
                assertEq(
                    sub.hasActiveSubscription(readers[r], writers[w]), g.expiresAt > block.timestamp, "active flag off"
                );
            }
        }
    }
}

/// @notice Stateless fuzz checks of the renew window edges, one subscription at a time.
contract PaywallSubscriptionWindowFuzzTest is Test {
    PaywallSubscription internal sub;
    RecordingUsdc internal usdc;
    address internal keeper = makeAddr("keeper");
    address internal reader = makeAddr("reader");
    address internal writer = makeAddr("writer");

    function setUp() public {
        vm.warp(1_700_000_000);
        usdc = new RecordingUsdc();
        sub = new PaywallSubscription(address(usdc), makeAddr("owner"), keeper);
        usdc.mint(reader, type(uint96).max);
        vm.prank(reader);
        usdc.approve(address(sub), type(uint256).max);
    }

    /// Renew succeeds exactly inside [end - 1 day, end + 3 days] and charges once.
    function testFuzz_renewOnlyInsideWindow(uint96 price, uint256 offset) public {
        price = uint96(bound(price, 1, type(uint96).max / 4));
        vm.prank(writer);
        sub.setPlan(price);
        vm.prank(reader);
        sub.subscribe(writer, price);
        (uint64 end,,) = sub.subs(writer, reader);

        uint256 t = bound(offset, block.timestamp, uint256(end) + 10 days);
        vm.warp(t);
        bool inside = t + 1 days >= end && t <= uint256(end) + 3 days;
        uint256 before = usdc.balanceOf(writer);

        vm.prank(keeper);
        if (inside) {
            sub.renew(writer, reader);
            assertEq(usdc.balanceOf(writer) - before, price);
            (uint64 next,,) = sub.subs(writer, reader);
            assertEq(next, (t > end ? t : end) + 30 days);
        } else {
            vm.expectRevert(PaywallSubscription.OutsideRenewWindow.selector);
            sub.renew(writer, reader);
            assertEq(usdc.balanceOf(writer), before);
        }
    }

    /// A raised plan above the reader's cap never charges, at any cap and price.
    function testFuzz_raisedPriceAboveCapNeverCharges(uint96 cap, uint96 newPrice) public {
        cap = uint96(bound(cap, 1, type(uint96).max - 1));
        newPrice = uint96(bound(newPrice, uint256(cap) + 1, type(uint96).max));
        vm.prank(writer);
        sub.setPlan(cap);
        vm.prank(reader);
        sub.subscribe(writer, cap);
        vm.prank(writer);
        sub.setPlan(newPrice);
        (uint64 end,,) = sub.subs(writer, reader);
        vm.warp(end);
        uint256 before = usdc.balanceOf(writer);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(PaywallSubscription.PriceAboveMax.selector, newPrice, cap));
        sub.renew(writer, reader);
        assertEq(usdc.balanceOf(writer), before);
    }

    /// After cancel, no caller at any later time can charge the reader.
    function testFuzz_cancelBlocksEveryLaterRenew(uint256 when, address caller) public {
        vm.prank(writer);
        sub.setPlan(5e6);
        vm.prank(reader);
        sub.subscribe(writer, 5e6);
        vm.prank(reader);
        sub.cancel(writer);
        vm.warp(bound(when, block.timestamp, block.timestamp + 400 days));
        uint256 readerBefore = usdc.balanceOf(reader);
        vm.prank(caller);
        vm.expectRevert();
        sub.renew(writer, reader);
        assertEq(usdc.balanceOf(reader), readerBefore);
    }
}
