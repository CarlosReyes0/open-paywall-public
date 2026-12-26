// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PaywallSubscription} from "../../src/v2/PaywallSubscription.sol";
import {OwnedV2} from "../../src/v2/Common.sol";
import {MockUsdcV2} from "./PaywallUnlock.t.sol";

contract PaywallSubscriptionTest is Test {
    PaywallSubscription sub;
    MockUsdcV2 usdc;

    address owner = address(0x5AFE);
    address keeper = address(0x4EE9);
    address writer = address(0x3171);
    address reader = address(0xEEAD);
    address stranger = address(0xBAD);
    uint256 constant PRICE = 5_000_000; // $5

    function setUp() public {
        usdc = new MockUsdcV2();
        sub = new PaywallSubscription(address(usdc), owner, keeper);
        vm.prank(writer);
        sub.setPlan(PRICE);
        usdc.mint(reader, 1_000 * PRICE);
        vm.prank(reader);
        usdc.approve(address(sub), 12 * PRICE);
    }

    function _subscribe() internal {
        vm.prank(reader);
        sub.subscribe(writer, PRICE);
    }

    function _expiresAt() internal view returns (uint256 expiresAt) {
        (uint64 e,,) = sub.subs(writer, reader);
        expiresAt = e;
    }

    function test_subscribe_pays_first_month() public {
        _subscribe();
        assertEq(usdc.balanceOf(writer), PRICE);
        assertTrue(sub.hasActiveSubscription(reader, writer));
        assertEq(_expiresAt(), block.timestamp + 30 days);
        assertEq(usdc.balanceOf(address(sub)), 0);
    }

    function test_subscribe_above_max_reverts() public {
        vm.prank(reader);
        vm.expectRevert(abi.encodeWithSelector(PaywallSubscription.PriceAboveMax.selector, PRICE, PRICE - 1));
        sub.subscribe(writer, PRICE - 1);
    }

    function test_no_plan_reverts() public {
        vm.prank(reader);
        vm.expectRevert(PaywallSubscription.PlanNotOffered.selector);
        sub.subscribe(stranger, PRICE);
    }

    /// A plan raised above the reader's max is not charged on renewal.
    function test_writer_cannot_charge_above_reader_max() public {
        _subscribe();
        vm.prank(writer);
        sub.setPlan(1_000 * PRICE);
        vm.warp(_expiresAt());
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(PaywallSubscription.PriceAboveMax.selector, 1_000 * PRICE, PRICE));
        sub.renew(writer, reader);
        assertEq(usdc.balanceOf(writer), PRICE);
    }

    function test_reader_can_accept_new_price() public {
        _subscribe();
        vm.prank(writer);
        sub.setPlan(2 * PRICE);
        vm.prank(reader);
        sub.setMaxPrice(writer, 2 * PRICE);
        vm.warp(_expiresAt());
        vm.prank(keeper);
        sub.renew(writer, reader);
        assertEq(usdc.balanceOf(writer), 3 * PRICE);
    }

    function test_strangers_and_writer_cannot_renew() public {
        _subscribe();
        vm.warp(_expiresAt());
        vm.prank(stranger);
        vm.expectRevert(PaywallSubscription.NotReaderOrKeeper.selector);
        sub.renew(writer, reader);
        vm.prank(writer);
        vm.expectRevert(PaywallSubscription.NotReaderOrKeeper.selector);
        sub.renew(writer, reader);
    }

    function test_renew_window() public {
        _subscribe();
        uint256 end = _expiresAt();
        vm.warp(end - 1 days - 1);
        vm.prank(keeper);
        vm.expectRevert(PaywallSubscription.OutsideRenewWindow.selector);
        sub.renew(writer, reader);

        // One day early: the new period starts when the old one ends.
        vm.warp(end - 1 days);
        vm.prank(keeper);
        sub.renew(writer, reader);
        assertEq(_expiresAt(), end + 30 days);

        // Can't renew twice in a row.
        vm.prank(keeper);
        vm.expectRevert(PaywallSubscription.OutsideRenewWindow.selector);
        sub.renew(writer, reader);
    }

    function test_late_renew_inside_grace_starts_now() public {
        _subscribe();
        uint256 end = _expiresAt();
        vm.warp(end + 2 days);
        vm.prank(reader);
        sub.renew(writer, reader);
        assertEq(_expiresAt(), end + 2 days + 30 days);
    }

    function test_after_grace_reader_must_resubscribe() public {
        _subscribe();
        vm.warp(_expiresAt() + 3 days + 1);
        vm.prank(keeper);
        vm.expectRevert(PaywallSubscription.OutsideRenewWindow.selector);
        sub.renew(writer, reader);
        vm.prank(reader);
        sub.subscribe(writer, PRICE);
        assertTrue(sub.hasActiveSubscription(reader, writer));
    }

    function test_cancel_keeps_access_until_period_end_and_stops_renewal() public {
        _subscribe();
        uint256 end = _expiresAt();
        vm.prank(reader);
        sub.cancel(writer);
        assertTrue(sub.hasActiveSubscription(reader, writer));
        vm.warp(end);
        assertFalse(sub.hasActiveSubscription(reader, writer));
        vm.prank(keeper);
        vm.expectRevert(PaywallSubscription.NotSubscribed.selector);
        sub.renew(writer, reader);
    }

    function test_plan_off_stops_renewal() public {
        _subscribe();
        vm.prank(writer);
        sub.setPlan(0);
        vm.warp(_expiresAt());
        vm.prank(keeper);
        vm.expectRevert(PaywallSubscription.PlanNotOffered.selector);
        sub.renew(writer, reader);
    }

    function test_already_active_reverts() public {
        _subscribe();
        vm.prank(reader);
        vm.expectRevert(PaywallSubscription.AlreadyActive.selector);
        sub.subscribe(writer, PRICE);
    }

    function test_only_owner_sets_keeper_and_two_step_owner() public {
        vm.prank(stranger);
        vm.expectRevert(OwnedV2.NotOwner.selector);
        sub.setKeeper(stranger);

        address safe = address(0xC0FFEE);
        vm.prank(owner);
        sub.transferOwnership(safe);
        vm.prank(safe);
        sub.acceptOwnership();
        assertEq(sub.owner(), safe);
        vm.prank(safe);
        sub.setKeeper(address(0));
        // With no keeper, only the reader can renew.
        _subscribe();
        vm.warp(_expiresAt());
        vm.prank(address(0));
        vm.expectRevert(PaywallSubscription.NotReaderOrKeeper.selector);
        sub.renew(writer, reader);
        vm.prank(reader);
        sub.renew(writer, reader);
    }
}
