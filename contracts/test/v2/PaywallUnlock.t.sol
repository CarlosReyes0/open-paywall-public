// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PaywallUnlock} from "../../src/v2/PaywallUnlock.sol";
import {OwnedV2, SafeTransfer} from "../../src/v2/Common.sol";

contract MockUsdcV2 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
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
        return true;
    }
}

contract PaywallUnlockTest is Test {
    PaywallUnlock pw;
    MockUsdcV2 usdc;

    uint256 constant PUBLISHER_KEY = 0xA11CE;
    uint256 constant ATTACKER_KEY = 0xBAD;
    address publisher;
    address attacker;
    address owner = address(0x5AFE);
    address relayer = address(0xBEEF);
    address reader = address(0xEEAD);

    bytes32 id = keccak256("my-article");
    uint256 constant PRICE = 500_000; // $0.50

    function setUp() public {
        publisher = vm.addr(PUBLISHER_KEY);
        attacker = vm.addr(ATTACKER_KEY);
        usdc = new MockUsdcV2();
        pw = new PaywallUnlock(address(usdc), owner, relayer);
    }

    // ------------------------------------------------------------ helpers

    function _sign(uint256 key, bytes32 structHash) internal view returns (bytes memory) {
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", pw.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _registerSig(uint256 key, bytes32 articleId, address pub, uint256 price, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _sign(
            key, keccak256(abi.encode(pw.REGISTER_TYPEHASH(), articleId, pub, price, pw.nonces(pub), deadline))
        );
    }

    function _register() internal {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _registerSig(PUBLISHER_KEY, id, publisher, PRICE, deadline);
        vm.prank(relayer);
        pw.registerFor(id, publisher, PRICE, deadline, sig);
    }

    function _fund(address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.prank(who);
        usdc.approve(address(pw), amount);
    }

    // ------------------------------------------------------- registration

    function test_relayer_registers_with_publisher_signature() public {
        _register();
        (uint256 price, address pub, bool active) = pw.getArticle(id);
        assertEq(price, PRICE);
        assertEq(pub, publisher);
        assertTrue(active);
        assertEq(pw.nonces(publisher), 1);
    }

    function test_only_relayer_can_register() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _registerSig(PUBLISHER_KEY, id, publisher, PRICE, deadline);
        vm.prank(attacker);
        vm.expectRevert(PaywallUnlock.NotRelayer.selector);
        pw.registerFor(id, publisher, PRICE, deadline, sig);
    }

    /// The relayer cannot make up a publisher: it needs that publisher's signature.
    function test_relayer_cannot_register_without_publisher_signature() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _registerSig(ATTACKER_KEY, id, publisher, PRICE, deadline);
        vm.prank(relayer);
        vm.expectRevert(PaywallUnlock.BadSignature.selector);
        pw.registerFor(id, publisher, PRICE, deadline, sig);
    }

    /// A signature names its price: the relayer cannot change it.
    function test_relayer_cannot_change_signed_price() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _registerSig(PUBLISHER_KEY, id, publisher, PRICE, deadline);
        vm.prank(relayer);
        vm.expectRevert(PaywallUnlock.BadSignature.selector);
        pw.registerFor(id, publisher, PRICE * 100, deadline, sig);
    }

    function test_expired_registration_reverts() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _registerSig(PUBLISHER_KEY, id, publisher, PRICE, deadline);
        vm.warp(deadline + 1);
        vm.prank(relayer);
        vm.expectRevert(PaywallUnlock.Expired.selector);
        pw.registerFor(id, publisher, PRICE, deadline, sig);
    }

    /// A second registration for a taken id fails.
    function test_taken_id_cannot_be_registered_again() public {
        _register();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _registerSig(ATTACKER_KEY, id, attacker, 1, deadline);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(PaywallUnlock.ArticleTaken.selector, publisher));
        pw.registerFor(id, attacker, 1, deadline, sig);
    }

    /// Re-sending the same publisher's registration can't reprice or reactivate.
    function test_reregistration_cannot_reprice_or_unpause() public {
        _register();
        vm.prank(owner);
        pw.setOwnerPaused(id, true);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _registerSig(PUBLISHER_KEY, id, publisher, 1, deadline);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(PaywallUnlock.ArticleTaken.selector, publisher));
        pw.registerFor(id, publisher, 1, deadline, sig);
        (uint256 price,, bool active) = pw.getArticle(id);
        assertEq(price, PRICE);
        assertFalse(active);
    }

    function test_used_signature_cannot_be_replayed() public {
        _register();
        bytes32 other = keccak256("other");
        uint256 deadline = block.timestamp + 1 hours;
        // Signed with nonce 0, which was used by the first registration.
        bytes memory stale = _sign(
            PUBLISHER_KEY, keccak256(abi.encode(pw.REGISTER_TYPEHASH(), other, publisher, PRICE, 0, deadline))
        );
        vm.prank(relayer);
        vm.expectRevert(PaywallUnlock.BadSignature.selector);
        pw.registerFor(other, publisher, PRICE, deadline, stale);
    }

    function test_bad_signature_lengths_are_rejected() public {
        vm.prank(relayer);
        vm.expectRevert(PaywallUnlock.BadSignature.selector);
        pw.registerFor(id, publisher, PRICE, block.timestamp + 1, hex"1234");
    }

    // ------------------------------------------------------------- price

    function test_only_publisher_sets_price() public {
        _register();
        vm.prank(relayer);
        vm.expectRevert(PaywallUnlock.NotPublisher.selector);
        pw.setPrice(id, 1);
        vm.prank(owner);
        vm.expectRevert(PaywallUnlock.NotPublisher.selector);
        pw.setPrice(id, 1);
        vm.prank(publisher);
        pw.setPrice(id, 2_000_000);
        (uint256 price,,) = pw.getArticle(id);
        assertEq(price, 2_000_000);
    }

    function test_signed_price_change_works_once() public {
        _register();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(
            PUBLISHER_KEY,
            keccak256(abi.encode(pw.SET_PRICE_TYPEHASH(), id, uint256(750_000), pw.nonces(publisher), deadline))
        );
        vm.prank(attacker); // anyone may send it
        pw.setPriceWithSig(id, 750_000, deadline, sig);
        (uint256 price,,) = pw.getArticle(id);
        assertEq(price, 750_000);
        vm.expectRevert(PaywallUnlock.BadSignature.selector);
        pw.setPriceWithSig(id, 750_000, deadline, sig);
    }

    function test_bump_nonce_cancels_unused_signatures() public {
        _register();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(
            PUBLISHER_KEY,
            keccak256(abi.encode(pw.SET_PRICE_TYPEHASH(), id, uint256(1), pw.nonces(publisher), deadline))
        );
        vm.prank(publisher);
        pw.bumpNonce();
        vm.expectRevert(PaywallUnlock.BadSignature.selector);
        pw.setPriceWithSig(id, 1, deadline, sig);
    }

    function test_zero_price_is_rejected() public {
        _register();
        vm.prank(publisher);
        vm.expectRevert(PaywallUnlock.InvalidPrice.selector);
        pw.setPrice(id, 0);
    }

    // ------------------------------------------------------------ unlock

    function test_unlock_pays_publisher_exact_price() public {
        _register();
        _fund(reader, PRICE);
        vm.prank(reader);
        pw.unlock(id, PRICE);
        assertTrue(pw.hasUnlocked(reader, id));
        assertEq(usdc.balanceOf(publisher), PRICE);
        assertEq(usdc.balanceOf(address(pw)), 0);
    }

    /// A price raised after the reader saw it is not charged.
    function test_price_raise_before_unlock_reverts() public {
        _register();
        _fund(reader, 100 * PRICE);
        vm.prank(publisher);
        pw.setPrice(id, 100 * PRICE);
        vm.prank(reader);
        vm.expectRevert(abi.encodeWithSelector(PaywallUnlock.PriceAboveMax.selector, 100 * PRICE, PRICE));
        pw.unlock(id, PRICE);
        assertEq(usdc.balanceOf(reader), 100 * PRICE);
    }

    function test_price_drop_charges_lower_price() public {
        _register();
        _fund(reader, PRICE);
        vm.prank(publisher);
        pw.setPrice(id, 100_000);
        vm.prank(reader);
        pw.unlock(id, PRICE);
        assertEq(usdc.balanceOf(publisher), 100_000);
    }

    function test_unlock_twice_reverts() public {
        _register();
        _fund(reader, 2 * PRICE);
        vm.startPrank(reader);
        pw.unlock(id, PRICE);
        vm.expectRevert(PaywallUnlock.AlreadyUnlocked.selector);
        pw.unlock(id, PRICE);
        vm.stopPrank();
    }

    function test_failed_transfer_reverts_and_leaves_no_unlock() public {
        _register();
        usdc.mint(reader, PRICE); // no approval
        vm.prank(reader);
        vm.expectRevert(SafeTransfer.TransferFailed.selector);
        pw.unlock(id, PRICE);
        assertFalse(pw.hasUnlocked(reader, id));
    }

    function test_unknown_article_reverts() public {
        vm.prank(reader);
        vm.expectRevert(PaywallUnlock.ArticleNotFound.selector);
        pw.unlock(keccak256("nope"), PRICE);
    }

    // ---------------------------------------------------- active / pause

    function test_publisher_cannot_undo_owner_pause() public {
        _register();
        vm.prank(owner);
        pw.setOwnerPaused(id, true);
        vm.prank(publisher);
        pw.setActive(id, true);
        (,, bool active) = pw.getArticle(id);
        assertFalse(active);
        _fund(reader, PRICE);
        vm.prank(reader);
        vm.expectRevert(PaywallUnlock.ArticleInactive.selector);
        pw.unlock(id, PRICE);
    }

    function test_publisher_can_hide_own_article() public {
        _register();
        vm.prank(publisher);
        pw.setActive(id, false);
        (,, bool active) = pw.getArticle(id);
        assertFalse(active);
        vm.prank(attacker);
        vm.expectRevert(PaywallUnlock.NotPublisher.selector);
        pw.setActive(id, true);
    }

    // -------------------------------------------------------------- owner

    function test_two_step_ownership() public {
        address safe = address(0xC0FFEE);
        vm.prank(owner);
        pw.transferOwnership(safe);
        assertEq(pw.owner(), owner);
        vm.prank(attacker);
        vm.expectRevert(OwnedV2.NotOwner.selector);
        pw.acceptOwnership();
        vm.prank(safe);
        pw.acceptOwnership();
        assertEq(pw.owner(), safe);
        assertEq(pw.pendingOwner(), address(0));
    }

    function test_only_owner_sets_relayer_and_pauses() public {
        _register();
        vm.prank(relayer);
        vm.expectRevert(OwnedV2.NotOwner.selector);
        pw.setRelayer(attacker);
        vm.prank(publisher);
        vm.expectRevert(OwnedV2.NotOwner.selector);
        pw.setOwnerPaused(id, false);
        vm.prank(owner);
        pw.setRelayer(address(0x1234));
        assertEq(pw.relayer(), address(0x1234));
    }
}
