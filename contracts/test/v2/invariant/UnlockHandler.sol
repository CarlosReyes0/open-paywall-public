// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PaywallUnlock} from "../../../src/v2/PaywallUnlock.sol";
import {RecordingUsdc} from "./SubscriptionHandler.sol";

/// @notice Drives PaywallUnlock with random registrations, price changes, signed
///         messages (valid and tampered), replays, pauses, relayer swaps and
///         unlocks from publishers, readers, the relayer, the owner and strangers.
///
///         Before each call the handler works out from its own model whether the
///         call should succeed. A call that succeeds when the model says it must
///         fail, or fails when the model says it must succeed, bumps a counter.
///         The invariant test asserts every counter stays 0.
contract UnlockHandler is Test {
    uint256 internal constant MAX_PRICE = 2_000e6; // $2,000
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    PaywallUnlock public immutable pw;
    /// A second deployment. Its signatures must never work on `pw`.
    PaywallUnlock public immutable twin;
    RecordingUsdc public immutable usdc;
    address public immutable owner;
    address public immutable stranger = makeAddr("stranger");
    uint256 internal constant ATTACKER_KEY = 0xBAD;
    address public immutable attacker = vm.addr(ATTACKER_KEY);

    uint256[] internal _pubKeys;
    address[] internal _publishers;
    address[] internal _readers;
    address[] internal _relayerPool;
    bytes32[] internal _ids;

    struct Ghost {
        address publisher;
        uint96 price;
        bool active;
        bool paused;
    }

    mapping(bytes32 => Ghost) internal _ghost;
    mapping(address => uint256) public ghostNonce;
    mapping(bytes32 => mapping(address => bool)) public ghostUnlocked;
    mapping(address => uint256) public ghostPaidBy;
    mapping(address => uint256) public ghostReceivedBy;
    uint256 public ghostTotalPaid;
    address public ghostRelayer;

    /// A signed call that went through, kept so it can be sent again later.
    struct Used {
        bool isRegister;
        bytes32 id;
        address publisher;
        uint256 price;
        uint256 deadline;
        bytes sig;
    }

    Used[] internal _used;

    // Rule breaks. All must stay 0.
    uint256 public registerAcceptedWhenInvalid;
    uint256 public registerRejectedWhenValid;
    uint256 public signedPriceAcceptedWhenInvalid;
    uint256 public signedPriceRejectedWhenValid;
    uint256 public replayAccepted;
    uint256 public directPriceAcceptedWhenInvalid;
    uint256 public directPriceRejectedWhenValid;
    uint256 public setActiveMismatch;
    uint256 public adminMismatch;
    uint256 public unlockAcceptedWhenInvalid;
    uint256 public unlockRejectedWhenValid;
    uint256 public chargedOtherThanListedPrice;
    uint256 public chargedAboveReaderMax;
    uint256 public fundsToWrongParty;
    uint256 public unexpectedTransferCount;

    // Coverage counters, so a run that never reaches the interesting paths is visible.
    mapping(bytes32 => uint256) public calls;

    constructor(PaywallUnlock pw_, RecordingUsdc usdc_, address owner_, address relayer_) {
        pw = pw_;
        usdc = usdc_;
        owner = owner_;
        ghostRelayer = relayer_;
        twin = new PaywallUnlock(address(usdc_), owner_, relayer_);
        _relayerPool.push(relayer_);
        _relayerPool.push(makeAddr("relayer2"));

        for (uint256 i; i < 3; ++i) {
            uint256 key = uint256(keccak256(abi.encode("publisher", i)));
            _pubKeys.push(key);
            _publishers.push(vm.addr(key));

            address r = makeAddr(string.concat("reader", vm.toString(i)));
            _readers.push(r);
            usdc.mint(r, type(uint128).max);
            vm.prank(r);
            usdc.approve(address(pw), type(uint256).max);
        }
        for (uint256 i; i < 4; ++i) {
            _ids.push(keccak256(bytes(string.concat("article-", vm.toString(i)))));
        }
    }

    // ---------------------------------------------------------------- views

    function ids() external view returns (bytes32[] memory) {
        return _ids;
    }

    function publishers() external view returns (address[] memory) {
        return _publishers;
    }

    function readers() external view returns (address[] memory) {
        return _readers;
    }

    /// Everyone who must never receive USDC.
    function bystanders() external view returns (address[] memory out) {
        out = new address[](_relayerPool.length + 3);
        for (uint256 i; i < _relayerPool.length; ++i) {
            out[i] = _relayerPool[i];
        }
        out[_relayerPool.length] = owner;
        out[_relayerPool.length + 1] = stranger;
        out[_relayerPool.length + 2] = attacker;
    }

    function ghost(bytes32 id) external view returns (Ghost memory) {
        return _ghost[id];
    }

    // -------------------------------------------------------------- helpers

    function _id(uint256 seed) internal view returns (bytes32) {
        return _ids[seed % _ids.length];
    }

    function _price(uint256 seed) internal pure returns (uint256) {
        // Mostly real prices; sometimes 0, the largest allowed, or one too large.
        uint256 pick = seed % 16;
        if (pick == 0) return 0;
        if (pick == 1) return type(uint96).max;
        if (pick == 2) return uint256(type(uint96).max) + 1 + (seed >> 8) % 1000;
        return bound(seed >> 8, 1, MAX_PRICE);
    }

    function _priceOk(uint256 price) internal pure returns (bool) {
        return price != 0 && price <= type(uint96).max;
    }

    /// Picks a caller: a publisher, the relayer (current or old), the owner, a stranger or the attacker.
    function _caller(uint256 seed) internal view returns (address) {
        uint256 pick = seed % 8;
        if (pick < 3) return _publishers[pick];
        if (pick < 5) return _relayerPool[pick - 3];
        if (pick == 5) return owner;
        if (pick == 6) return stranger;
        return attacker;
    }

    function _structHash(bool isRegister, bytes32 id, address publisher, uint256 price, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes32)
    {
        return isRegister
            ? keccak256(abi.encode(pw.REGISTER_TYPEHASH(), id, publisher, price, nonce, deadline))
            : keccak256(abi.encode(pw.SET_PRICE_TYPEHASH(), id, price, nonce, deadline));
    }

    function _domain(address verifyingContract) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                DOMAIN_TYPEHASH, keccak256("Open Paywall Unlock"), keccak256("1"), block.chainid, verifyingContract
            )
        );
    }

    function _signDigest(uint256 key, bytes32 domain, bytes32 structHash) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
        return abi.encodePacked(r, s, v);
    }

    /// Ways to spoil a signed message. Modes 0-2 leave it valid.
    /// 3 wrong signer, 4 other price signed, 5 other article signed, 6 wrong nonce,
    /// 7 other deadline signed, 8 high-s copy of a valid signature, 9 another
    /// deployment's domain, 10 the other message type, 11 wrong length,
    /// 12 (register) message names another publisher.
    uint256 internal constant TAMPER_MODES = 13;

    struct SigCall {
        bool isRegister;
        bytes32 id;
        address publisher; // who must have signed
        uint256 signerKey; // key of `publisher`, used when untampered
        uint256 price;
        uint256 deadline;
    }

    function _buildSig(SigCall memory c, uint256 mode, uint256 seed) internal view returns (bytes memory sig) {
        uint256 key = c.signerKey;
        bytes32 id = c.id;
        address pub = c.publisher;
        uint256 price = c.price;
        uint256 nonce = ghostNonce[c.publisher];
        uint256 deadline = c.deadline;
        bool isRegister = c.isRegister;
        bytes32 domain = pw.DOMAIN_SEPARATOR();

        if (mode == 3) {
            key = seed % 2 == 0 ? ATTACKER_KEY : _otherKey(c.publisher);
        } else if (mode == 4) {
            price = price + 1;
        } else if (mode == 5) {
            id = keccak256(abi.encode(id, "other"));
        } else if (mode == 6) {
            nonce = (nonce > 0 && seed % 2 == 0) ? nonce - 1 : nonce + 1;
        } else if (mode == 7) {
            deadline = deadline + 1;
        } else if (mode == 9) {
            domain = seed % 2 == 0 ? twin.DOMAIN_SEPARATOR() : _domain(address(uint160(seed) | 1));
        } else if (mode == 10) {
            isRegister = !isRegister;
        } else if (mode == 12 && c.isRegister) {
            pub = _publishers[(_indexOf(c.publisher) + 1) % _publishers.length];
        }

        sig = _signDigest(key, domain, _structHash(isRegister, id, pub, price, nonce, deadline));

        if (mode == 8) {
            // Same signer, mirrored s: ecrecover accepts it, the contract must not.
            (bytes32 r, bytes32 s, uint8 v) = _split(sig);
            sig = abi.encodePacked(r, bytes32(SECP256K1_N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        } else if (mode == 11) {
            sig = seed % 2 == 0 ? abi.encodePacked(sig, uint8(0)) : _trim(sig);
        }
    }

    function _sigUntampered(SigCall memory c, uint256 mode) internal pure returns (bool) {
        if (mode < 3) return true;
        if (mode == 12 && !c.isRegister) return true; // mode 12 only applies to registration
        return false;
    }

    function _otherKey(address publisher) internal view returns (uint256) {
        return _pubKeys[(_indexOf(publisher) + 1) % _pubKeys.length];
    }

    function _indexOf(address publisher) internal view returns (uint256) {
        for (uint256 i; i < _publishers.length; ++i) {
            if (_publishers[i] == publisher) return i;
        }
        revert("unknown publisher");
    }

    function _split(bytes memory sig) internal pure returns (bytes32 r, bytes32 s, uint8 v) {
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
    }

    function _trim(bytes memory sig) internal pure returns (bytes memory out) {
        out = new bytes(64);
        for (uint256 i; i < 64; ++i) {
            out[i] = sig[i];
        }
    }

    /// Deadline: mostly in the future, sometimes exactly now (still valid), sometimes past.
    function _deadline(uint256 seed) internal view returns (uint256) {
        uint256 pick = seed % 6;
        if (pick == 0) return block.timestamp;
        if (pick == 1) return block.timestamp - 1 - (seed >> 8) % 1 days;
        return block.timestamp + (seed >> 8) % 7 days;
    }

    /// No call except a successful unlock may move USDC.
    function _checkNoTransfer(uint256 logBefore) internal {
        if (usdc.logLength() != logBefore) unexpectedTransferCount++;
    }

    function _bumpNonce(address publisher) internal {
        ghostNonce[publisher]++;
    }

    // -------------------------------------------------------------- actions

    /// Registration, signed (or not) by a publisher and sent by the relayer (or not).
    function registerFor(
        uint256 idSeed,
        uint256 pubSeed,
        uint256 priceSeed,
        uint256 deadlineSeed,
        uint256 tamperSeed,
        uint256 callerSeed
    ) external {
        uint256 p = pubSeed % _publishers.length;
        SigCall memory c = SigCall({
            isRegister: true,
            id: _id(idSeed),
            publisher: _publishers[p],
            signerKey: _pubKeys[p],
            price: _price(priceSeed),
            deadline: _deadline(deadlineSeed)
        });
        uint256 mode = tamperSeed % TAMPER_MODES;
        bytes memory sig = _buildSig(c, mode, tamperSeed >> 8);
        // The relayer sends most of them, so valid ones land often.
        address caller = callerSeed % 4 == 0 ? _caller(callerSeed >> 2) : ghostRelayer;

        bool expected = caller == ghostRelayer && _ghost[c.id].publisher == address(0) && _priceOk(c.price)
            && block.timestamp <= c.deadline && _sigUntampered(c, mode);

        uint256 logBefore = usdc.logLength();
        vm.prank(caller);
        try pw.registerFor(c.id, c.publisher, c.price, c.deadline, sig) {
            if (!expected) {
                registerAcceptedWhenInvalid++;
                return;
            }
            _ghost[c.id] = Ghost({publisher: c.publisher, price: uint96(c.price), active: true, paused: false});
            _bumpNonce(c.publisher);
            _used.push(Used(true, c.id, c.publisher, c.price, c.deadline, sig));
            calls["registerFor.ok"]++;
        } catch {
            if (expected) registerRejectedWhenValid++;
            calls["registerFor.rejected"]++;
        }
        _checkNoTransfer(logBefore);
    }

    /// Gasless price change: anyone sends a message the publisher signed (or didn't).
    function setPriceWithSig(
        uint256 idSeed,
        uint256 priceSeed,
        uint256 deadlineSeed,
        uint256 tamperSeed,
        uint256 callerSeed
    ) external {
        bytes32 id = _id(idSeed);
        address publisher = _ghost[id].publisher;
        // For an unregistered article, sign as some publisher anyway: it must still fail.
        uint256 p = publisher == address(0) ? callerSeed % _publishers.length : _indexOf(publisher);
        SigCall memory c = SigCall({
            isRegister: false,
            id: id,
            publisher: _publishers[p],
            signerKey: _pubKeys[p],
            price: _price(priceSeed),
            deadline: _deadline(deadlineSeed)
        });
        uint256 mode = tamperSeed % TAMPER_MODES;
        bytes memory sig = _buildSig(c, mode, tamperSeed >> 8);
        address caller = _caller(callerSeed >> 8);

        bool expected =
            publisher != address(0) && _priceOk(c.price) && block.timestamp <= c.deadline && _sigUntampered(c, mode);

        uint256 logBefore = usdc.logLength();
        vm.prank(caller);
        try pw.setPriceWithSig(id, c.price, c.deadline, sig) {
            if (!expected) {
                signedPriceAcceptedWhenInvalid++;
                return;
            }
            _ghost[id].price = uint96(c.price);
            _bumpNonce(publisher);
            _used.push(Used(false, id, publisher, c.price, c.deadline, sig));
            calls["setPriceWithSig.ok"]++;
        } catch {
            if (expected) signedPriceRejectedWhenValid++;
            calls["setPriceWithSig.rejected"]++;
        }
        _checkNoTransfer(logBefore);
    }

    /// Sends a signature that already went through again, as is or on another article.
    function replay(uint256 usedSeed, uint256 idSeed, bool sameArticle) external {
        if (_used.length == 0) return;
        Used memory u = _used[usedSeed % _used.length];
        bytes32 id = sameArticle ? u.id : _id(idSeed);
        uint256 logBefore = usdc.logLength();
        bool ok;
        if (u.isRegister) {
            vm.prank(ghostRelayer);
            try pw.registerFor(id, u.publisher, u.price, u.deadline, u.sig) {
                ok = true;
            } catch {}
        } else {
            vm.prank(stranger);
            try pw.setPriceWithSig(id, u.price, u.deadline, u.sig) {
                ok = true;
            } catch {}
        }
        if (ok) replayAccepted++;
        _checkNoTransfer(logBefore);
        calls["replay"]++;
    }

    /// Direct price change from some caller.
    function setPrice(uint256 idSeed, uint256 priceSeed, uint256 callerSeed) external {
        bytes32 id = _id(idSeed);
        uint256 price = _price(priceSeed);
        // Half the time the real publisher calls, so valid changes land often.
        address publisher = _ghost[id].publisher;
        address caller = (callerSeed % 2 == 0 && publisher != address(0)) ? publisher : _caller(callerSeed >> 1);
        bool expected = publisher != address(0) && caller == publisher && _priceOk(price);

        uint256 logBefore = usdc.logLength();
        vm.prank(caller);
        try pw.setPrice(id, price) {
            if (!expected) {
                directPriceAcceptedWhenInvalid++;
                return;
            }
            _ghost[id].price = uint96(price);
            calls["setPrice.ok"]++;
        } catch {
            if (expected) directPriceRejectedWhenValid++;
        }
        _checkNoTransfer(logBefore);
    }

    function setActive(uint256 idSeed, bool active, uint256 callerSeed) external {
        bytes32 id = _id(idSeed);
        address publisher = _ghost[id].publisher;
        address caller = (callerSeed % 2 == 0 && publisher != address(0)) ? publisher : _caller(callerSeed >> 1);
        bool expected = publisher != address(0) && caller == publisher;

        uint256 logBefore = usdc.logLength();
        vm.prank(caller);
        try pw.setActive(id, active) {
            if (!expected) {
                setActiveMismatch++;
                return;
            }
            _ghost[id].active = active;
        } catch {
            if (expected) setActiveMismatch++;
        }
        _checkNoTransfer(logBefore);
    }

    function bumpNonce(uint256 callerSeed) external {
        address caller = _caller(callerSeed);
        vm.prank(caller);
        pw.bumpNonce();
        _bumpNonce(caller);
        calls["bumpNonce"]++;
    }

    function setOwnerPaused(uint256 idSeed, bool paused, uint256 callerSeed) external {
        bytes32 id = _id(idSeed);
        address caller = callerSeed % 2 == 0 ? owner : _caller(callerSeed >> 1);
        bool expected = caller == owner && _ghost[id].publisher != address(0);

        uint256 logBefore = usdc.logLength();
        vm.prank(caller);
        try pw.setOwnerPaused(id, paused) {
            if (!expected) {
                adminMismatch++;
                return;
            }
            _ghost[id].paused = paused;
        } catch {
            if (expected) adminMismatch++;
        }
        _checkNoTransfer(logBefore);
    }

    function setRelayer(uint256 newSeed, uint256 callerSeed) external {
        address next = _relayerPool[newSeed % _relayerPool.length];
        address caller = callerSeed % 2 == 0 ? owner : _caller(callerSeed >> 1);
        bool expected = caller == owner;

        vm.prank(caller);
        try pw.setRelayer(next) {
            if (!expected) {
                adminMismatch++;
                return;
            }
            ghostRelayer = next;
            calls["setRelayer"]++;
        } catch {
            if (expected) adminMismatch++;
        }
    }

    /// A reader pays, with a cap at, below or above the listed price.
    function unlock(uint256 idSeed, uint256 readerSeed, uint256 maxSeed) external {
        bytes32 id = _id(idSeed);
        address reader = _readers[readerSeed % _readers.length];
        Ghost memory g = _ghost[id];
        uint256 maxPrice;
        uint256 pick = maxSeed % 4;
        if (pick == 0) maxPrice = g.price;
        else if (pick == 1) maxPrice = g.price == 0 ? 0 : g.price - 1;
        else if (pick == 2) maxPrice = uint256(g.price) + (maxSeed >> 8) % MAX_PRICE;
        else maxPrice = _price(maxSeed >> 8);

        bool expected =
            g.publisher != address(0) && g.active && !g.paused && !ghostUnlocked[id][reader] && g.price <= maxPrice;

        uint256 logBefore = usdc.logLength();
        vm.prank(reader);
        try pw.unlock(id, maxPrice) {
            if (!expected) {
                unlockAcceptedWhenInvalid++;
                return;
            }
            if (usdc.logLength() - logBefore != 1) {
                unexpectedTransferCount++;
                return;
            }
            RecordingUsdc.Transfer memory t = usdc.logAt(logBefore);
            if (t.spender != address(pw) || t.from != reader || t.to != g.publisher) fundsToWrongParty++;
            if (t.amount != g.price) chargedOtherThanListedPrice++;
            if (t.amount > maxPrice) chargedAboveReaderMax++;
            ghostUnlocked[id][reader] = true;
            ghostPaidBy[reader] += t.amount;
            ghostReceivedBy[t.to] += t.amount;
            ghostTotalPaid += t.amount;
            calls["unlock.ok"]++;
        } catch {
            if (expected) unlockRejectedWhenValid++;
            _checkNoTransfer(logBefore);
        }
    }

    function warp(uint256 secondsSeed) external {
        vm.warp(block.timestamp + secondsSeed % 3 days);
    }
}
