// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PaywallUnlock} from "../../../src/v2/PaywallUnlock.sol";
import {RecordingUsdc} from "./SubscriptionHandler.sol";
import {UnlockHandler} from "./UnlockHandler.sol";

/// @notice Stateful fuzzing of PaywallUnlock (v2). The handler runs long random
///         sequences of registrations, signed and direct price changes, tampered
///         and replayed signatures, pauses, relayer swaps, unlocks and time jumps;
///         these invariants must hold after every step.
///
///         Depth and runs come from foundry.toml or FOUNDRY_INVARIANT_* env vars:
///         CI sets them on pull requests and much higher on the nightly run.
contract PaywallUnlockInvariantTest is Test {
    PaywallUnlock internal pw;
    RecordingUsdc internal usdc;
    UnlockHandler internal handler;
    uint256 internal mintedAtStart;

    function setUp() public {
        vm.warp(1_700_000_000);
        usdc = new RecordingUsdc();
        address owner = makeAddr("owner");
        address relayer = makeAddr("relayer");
        pw = new PaywallUnlock(address(usdc), owner, relayer);
        handler = new UnlockHandler(pw, usdc, owner, relayer);
        mintedAtStart = usdc.totalSupply();

        bytes4[] memory selectors = new bytes4[](14);
        selectors[0] = UnlockHandler.registerFor.selector;
        selectors[1] = UnlockHandler.registerFor.selector; // registration and signed prices are the
        selectors[2] = UnlockHandler.setPriceWithSig.selector; // focus here: weight them up
        selectors[3] = UnlockHandler.setPriceWithSig.selector;
        selectors[4] = UnlockHandler.replay.selector;
        selectors[5] = UnlockHandler.setPrice.selector;
        selectors[6] = UnlockHandler.setActive.selector;
        selectors[7] = UnlockHandler.bumpNonce.selector;
        selectors[8] = UnlockHandler.setOwnerPaused.selector;
        selectors[9] = UnlockHandler.setRelayer.selector;
        selectors[10] = UnlockHandler.unlock.selector;
        selectors[11] = UnlockHandler.unlock.selector;
        selectors[12] = UnlockHandler.unlock.selector;
        selectors[13] = UnlockHandler.warp.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// Registration only goes through when the relayer sends a message the named
    /// publisher signed, unchanged, unexpired, with their current nonce; and every
    /// such registration does go through.
    function invariant_registrationNeedsPublisherSignature() public view {
        assertEq(handler.registerAcceptedWhenInvalid(), 0, "bad registration accepted");
        assertEq(handler.registerRejectedWhenValid(), 0, "valid registration rejected");
    }

    /// A signed price change only works with the real publisher's untampered,
    /// unexpired signature, and never twice.
    function invariant_signaturesCannotBeForgedOrReused() public view {
        assertEq(handler.signedPriceAcceptedWhenInvalid(), 0, "bad signed price accepted");
        assertEq(handler.signedPriceRejectedWhenValid(), 0, "valid signed price rejected");
        assertEq(handler.replayAccepted(), 0, "used signature accepted again");
    }

    /// Only the article's publisher changes its price or hides it; only the owner
    /// pauses articles or changes the relayer.
    function invariant_onlyPublisherSetsPrice() public view {
        assertEq(handler.directPriceAcceptedWhenInvalid(), 0, "price changed by non-publisher or to bad value");
        assertEq(handler.directPriceRejectedWhenValid(), 0, "publisher could not set price");
        assertEq(handler.setActiveMismatch(), 0, "setActive allowed wrong caller or blocked publisher");
        assertEq(handler.adminMismatch(), 0, "owner-only action allowed wrong caller or blocked owner");
        assertEq(pw.relayer(), handler.ghostRelayer(), "relayer drifted");
    }

    /// On-chain article records, the view the server reads, and every nonce
    /// match the model. A publisher, once set, never changes.
    function invariant_registryMatchesModel() public view {
        bytes32[] memory ids = handler.ids();
        for (uint256 i; i < ids.length; ++i) {
            (address publisher, uint96 price, bool active, bool paused) = pw.articles(ids[i]);
            UnlockHandler.Ghost memory g = handler.ghost(ids[i]);
            assertEq(publisher, g.publisher, "publisher drifted");
            assertEq(price, g.price, "price drifted");
            assertEq(active, g.active, "active flag drifted");
            assertEq(paused, g.paused, "pause flag drifted");

            (uint256 viewPrice, address viewPublisher, bool viewActive) = pw.getArticle(ids[i]);
            assertEq(viewPrice, g.price, "getArticle price off");
            assertEq(viewPublisher, g.publisher, "getArticle publisher off");
            assertEq(viewActive, g.publisher != address(0) && g.active && !g.paused, "getArticle active off");
        }
        address[] memory pubs = handler.publishers();
        for (uint256 i; i < pubs.length; ++i) {
            assertEq(pw.nonces(pubs[i]), handler.ghostNonce(pubs[i]), "nonce drifted");
        }
        assertEq(pw.nonces(handler.attacker()), handler.ghostNonce(handler.attacker()), "nonce drifted");
    }

    /// Every unlock charges exactly the listed price, never above the reader's cap,
    /// and pays the article's publisher. Valid unlocks always go through.
    function invariant_paymentMatchesListedPrice() public view {
        assertEq(handler.chargedOtherThanListedPrice(), 0, "charged other than listed price");
        assertEq(handler.chargedAboveReaderMax(), 0, "charged above reader cap");
        assertEq(handler.unlockAcceptedWhenInvalid(), 0, "unlock went through when it should not");
        assertEq(handler.unlockRejectedWhenValid(), 0, "valid unlock rejected");

        bytes32[] memory ids = handler.ids();
        address[] memory readers = handler.readers();
        for (uint256 i; i < ids.length; ++i) {
            for (uint256 r; r < readers.length; ++r) {
                assertEq(
                    pw.hasUnlocked(readers[r], ids[i]), handler.ghostUnlocked(ids[i], readers[r]), "unlock flag drifted"
                );
            }
        }
    }

    /// Money only moves reader -> publisher, the contract never keeps any, and
    /// the relayer, owner, strangers and attacker never receive any.
    function invariant_fundsOnlyGoFromReaderToPublisher() public view {
        assertEq(handler.fundsToWrongParty(), 0, "funds moved to or from the wrong party");
        assertEq(handler.unexpectedTransferCount(), 0, "unexpected transfer");
        assertEq(usdc.balanceOf(address(pw)), 0, "contract holds USDC");

        address[] memory others = handler.bystanders();
        for (uint256 i; i < others.length; ++i) {
            assertEq(usdc.balanceOf(others[i]), 0, "bystander received USDC");
        }

        address[] memory readers = handler.readers();
        for (uint256 i; i < readers.length; ++i) {
            assertEq(
                usdc.balanceOf(readers[i]),
                mintedAtStart / readers.length - handler.ghostPaidBy(readers[i]),
                "reader balance off"
            );
        }
        address[] memory pubs = handler.publishers();
        uint256 total;
        for (uint256 i; i < pubs.length; ++i) {
            assertEq(usdc.balanceOf(pubs[i]), handler.ghostReceivedBy(pubs[i]), "publisher balance off");
            total += usdc.balanceOf(pubs[i]);
        }
        assertEq(total, handler.ghostTotalPaid(), "total paid off");
        assertEq(usdc.totalSupply(), mintedAtStart, "supply changed");
    }
}

/// @notice Stateless fuzz checks of signatures and payments, one call at a time.
contract PaywallUnlockSignatureFuzzTest is Test {
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    PaywallUnlock internal pw;
    RecordingUsdc internal usdc;
    address internal relayer = makeAddr("relayer");
    address internal reader = makeAddr("reader");
    uint256 internal constant PUBLISHER_KEY = 0xA11CE;
    address internal publisher;
    bytes32 internal id = keccak256("fuzz-article");

    function setUp() public {
        vm.warp(1_700_000_000);
        publisher = vm.addr(PUBLISHER_KEY);
        usdc = new RecordingUsdc();
        pw = new PaywallUnlock(address(usdc), makeAddr("owner"), relayer);
        usdc.mint(reader, type(uint128).max);
        vm.prank(reader);
        usdc.approve(address(pw), type(uint256).max);
    }

    function _sign(uint256 key, bytes32 structHash) internal view returns (bytes memory) {
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", pw.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _register(uint256 price) internal {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(
            PUBLISHER_KEY,
            keccak256(abi.encode(pw.REGISTER_TYPEHASH(), id, publisher, price, pw.nonces(publisher), deadline))
        );
        vm.prank(relayer);
        pw.registerFor(id, publisher, price, deadline, sig);
    }

    /// Random bytes never pass as a publisher's signature.
    function testFuzz_randomBytesNeverRegister(bytes calldata sig, uint256 price) public {
        price = bound(price, 1, type(uint96).max);
        vm.prank(relayer);
        vm.expectRevert();
        pw.registerFor(id, publisher, price, block.timestamp + 1 hours, sig);
        (address pub,,,) = pw.articles(id);
        assertEq(pub, address(0));
    }

    /// A signature from any key but the publisher's never registers for them.
    function testFuzz_otherKeyNeverRegisters(uint256 key, uint256 price) public {
        key = bound(key, 1, SECP256K1_N - 1);
        vm.assume(vm.addr(key) != publisher);
        price = bound(price, 1, type(uint96).max);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(key, keccak256(abi.encode(pw.REGISTER_TYPEHASH(), id, publisher, price, 0, deadline)));
        vm.prank(relayer);
        vm.expectRevert(PaywallUnlock.BadSignature.selector);
        pw.registerFor(id, publisher, price, deadline, sig);
    }

    /// The high-s twin of a valid signature is always rejected, and the original still works.
    function testFuzz_highSTwinRejected(uint256 price) public {
        _register(1e6);
        price = bound(price, 1, type(uint96).max);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(
            PUBLISHER_KEY, keccak256(abi.encode(pw.SET_PRICE_TYPEHASH(), id, price, pw.nonces(publisher), deadline))
        );
        (bytes32 r, bytes32 s) = abi.decode(sig, (bytes32, bytes32));
        uint8 v = uint8(sig[64]);
        bytes memory twin = abi.encodePacked(r, bytes32(SECP256K1_N - uint256(s)), v == 27 ? uint8(28) : uint8(27));

        vm.expectRevert(PaywallUnlock.BadSignature.selector);
        pw.setPriceWithSig(id, price, deadline, twin);
        pw.setPriceWithSig(id, price, deadline, sig);
        (, uint96 stored,,) = pw.articles(id);
        assertEq(stored, price);
    }

    /// A signed price works exactly until its deadline (inclusive), then never.
    function testFuzz_signedPriceDeadline(uint256 deadlineOffset, uint256 at) public {
        _register(1e6);
        uint256 deadline = block.timestamp + bound(deadlineOffset, 0, 30 days);
        bytes memory sig = _sign(
            PUBLISHER_KEY, keccak256(abi.encode(pw.SET_PRICE_TYPEHASH(), id, 2e6, pw.nonces(publisher), deadline))
        );
        vm.warp(bound(at, block.timestamp, deadline + 30 days));
        if (block.timestamp <= deadline) {
            pw.setPriceWithSig(id, 2e6, deadline, sig);
            (, uint96 stored,,) = pw.articles(id);
            assertEq(stored, 2e6);
        } else {
            vm.expectRevert(PaywallUnlock.Expired.selector);
            pw.setPriceWithSig(id, 2e6, deadline, sig);
        }
    }

    /// An unlock charges exactly the listed price to the publisher, or reverts
    /// without charging if the price is above the reader's cap.
    function testFuzz_unlockChargesListedPriceOrNothing(uint96 price, uint256 maxPrice) public {
        price = uint96(bound(price, 1, type(uint96).max));
        _register(price);
        uint256 readerBefore = usdc.balanceOf(reader);
        vm.prank(reader);
        if (price <= maxPrice) {
            pw.unlock(id, maxPrice);
            assertEq(usdc.balanceOf(publisher), price);
            assertEq(readerBefore - usdc.balanceOf(reader), price);
            assertTrue(pw.hasUnlocked(reader, id));
        } else {
            vm.expectRevert(abi.encodeWithSelector(PaywallUnlock.PriceAboveMax.selector, uint256(price), maxPrice));
            pw.unlock(id, maxPrice);
            assertEq(usdc.balanceOf(reader), readerBefore);
            assertFalse(pw.hasUnlocked(reader, id));
        }
        assertEq(usdc.balanceOf(address(pw)), 0);
    }
}
