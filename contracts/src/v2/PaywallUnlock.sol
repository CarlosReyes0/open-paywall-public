// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {OwnedV2, SafeTransfer} from "./Common.sol";

/**
 * @title PaywallUnlock (v2, USDC only)
 * @notice One contract for article ownership, price and unlocks.
 *
 *  - Registration goes through the relayer and carries the publisher's signature.
 *    The relayer picks which signed registrations to send; it cannot pick the
 *    publisher or sign for one. A publisher's own slug can't be front-run by a
 *    stranger, because a stranger has no relayer.
 *  - Only the publisher sets the price: directly, or by signature (sent by anyone).
 *  - A reader passes the most they agreed to pay. If the price rose, unlock reverts.
 *  - The owner (a Safe) can pause an article and change the relayer. It cannot
 *    change a price, a publisher, or move funds. A publisher cannot undo an owner pause.
 *  - The contract never holds USDC: unlock moves it straight from reader to publisher.
 *
 * articleId = keccak256(bytes(slug)), same as the widget. Prices are USDC base units
 * (6 decimals): $1.00 = 1_000_000.
 */
contract PaywallUnlock is OwnedV2 {
    struct Article {
        address publisher;
        uint96 priceUsdc;
        bool publisherActive;
        bool ownerPaused;
    }

    bytes32 public constant REGISTER_TYPEHASH = keccak256(
        "Register(bytes32 articleId,address publisher,uint256 priceUsdc,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant SET_PRICE_TYPEHASH = keccak256(
        "SetPrice(bytes32 articleId,uint256 priceUsdc,uint256 nonce,uint256 deadline)"
    );

    address public immutable usdc;
    address public relayer;

    mapping(bytes32 => Article) public articles;
    mapping(bytes32 => mapping(address => bool)) public unlocked;
    /// @notice Per-publisher signature counter. Each signed message uses the next value once.
    mapping(address => uint256) public nonces;

    event ArticleRegistered(bytes32 indexed articleId, uint256 priceWei, address indexed publisher);
    event ArticleUpdated(bytes32 indexed articleId, uint256 priceWei);
    event ArticleUnlocked(address indexed reader, bytes32 indexed articleId, uint256 amount, address indexed publisher);
    event ActiveSet(bytes32 indexed articleId, bool active);
    event OwnerPauseSet(bytes32 indexed articleId, bool paused);
    event RelayerUpdated(address indexed previousRelayer, address indexed newRelayer);

    error NotRelayer();
    error NotPublisher();
    error InvalidPrice();
    error ArticleNotFound();
    error ArticleInactive();
    error ArticleTaken(address publisher);
    error AlreadyUnlocked();
    error PriceAboveMax(uint256 price, uint256 maxPrice);
    error BadSignature();
    error Expired();

    constructor(address usdcToken, address initialOwner, address initialRelayer)
        OwnedV2(initialOwner, "Open Paywall Unlock")
    {
        if (usdcToken == address(0) || initialRelayer == address(0)) revert InvalidAddress();
        usdc = usdcToken;
        relayer = initialRelayer;
        emit RelayerUpdated(address(0), initialRelayer);
    }

    // ---------------------------------------------------------------- owner

    function setRelayer(address newRelayer) external onlyOwner {
        if (newRelayer == address(0)) revert InvalidAddress();
        emit RelayerUpdated(relayer, newRelayer);
        relayer = newRelayer;
    }

    /// @notice Emergency pause or resume of one article. Existing unlocks still count.
    function setOwnerPaused(bytes32 articleId, bool paused) external onlyOwner {
        if (articles[articleId].publisher == address(0)) revert ArticleNotFound();
        articles[articleId].ownerPaused = paused;
        emit OwnerPauseSet(articleId, paused);
    }

    // ---------------------------------------------------------- registration

    /**
     * @notice Relayer registers an article for a publisher who signed it.
     * @dev Re-registering by the same publisher only fails (ArticleTaken is for
     *      others); it never reprices or reactivates. Use setPrice / setActive.
     */
    function registerFor(
        bytes32 articleId,
        address publisher,
        uint256 priceUsdc,
        uint256 deadline,
        bytes calldata signature
    ) external {
        if (msg.sender != relayer) revert NotRelayer();
        if (publisher == address(0)) revert InvalidAddress();
        _checkPrice(priceUsdc);
        address existing = articles[articleId].publisher;
        if (existing != address(0)) revert ArticleTaken(existing);
        _useSignature(
            publisher,
            keccak256(abi.encode(REGISTER_TYPEHASH, articleId, publisher, priceUsdc, nonces[publisher], deadline)),
            deadline,
            signature
        );
        articles[articleId] = Article({
            publisher: publisher,
            priceUsdc: uint96(priceUsdc),
            publisherActive: true,
            ownerPaused: false
        });
        emit ArticleRegistered(articleId, priceUsdc, publisher);
    }

    // ----------------------------------------------------------------- price

    function setPrice(bytes32 articleId, uint256 priceUsdc) external {
        if (msg.sender != _publisherOf(articleId)) revert NotPublisher();
        _setPrice(articleId, priceUsdc);
    }

    /// @notice Gasless price change: anyone may send the publisher's signed message.
    function setPriceWithSig(bytes32 articleId, uint256 priceUsdc, uint256 deadline, bytes calldata signature)
        external
    {
        address publisher = _publisherOf(articleId);
        _useSignature(
            publisher,
            keccak256(abi.encode(SET_PRICE_TYPEHASH, articleId, priceUsdc, nonces[publisher], deadline)),
            deadline,
            signature
        );
        _setPrice(articleId, priceUsdc);
    }

    /// @notice Publisher hides or shows their own article. Cannot undo an owner pause.
    function setActive(bytes32 articleId, bool active) external {
        if (msg.sender != _publisherOf(articleId)) revert NotPublisher();
        articles[articleId].publisherActive = active;
        emit ActiveSet(articleId, active);
    }

    /// @notice Invalidate every unused signature of the caller.
    function bumpNonce() external {
        nonces[msg.sender]++;
    }

    // ---------------------------------------------------------------- reader

    /**
     * @notice Pay the article price in USDC. Reverts if it is above `maxPrice`.
     * @dev The reader approves this contract for the price first (exact approval).
     */
    function unlock(bytes32 articleId, uint256 maxPrice) external {
        Article memory a = articles[articleId];
        if (a.publisher == address(0)) revert ArticleNotFound();
        if (!a.publisherActive || a.ownerPaused) revert ArticleInactive();
        if (unlocked[articleId][msg.sender]) revert AlreadyUnlocked();
        uint256 price = a.priceUsdc;
        if (price > maxPrice) revert PriceAboveMax(price, maxPrice);

        unlocked[articleId][msg.sender] = true;
        SafeTransfer.transferFrom(usdc, msg.sender, a.publisher, price);
        emit ArticleUnlocked(msg.sender, articleId, price, a.publisher);
    }

    // ----------------------------------------------------------------- views

    function hasUnlocked(address reader, bytes32 articleId) external view returns (bool) {
        return unlocked[articleId][reader];
    }

    /// @notice Same shape as v1 getArticle: (price, publisher, active).
    function getArticle(bytes32 articleId) external view returns (uint256 priceWei, address publisher, bool active) {
        Article memory a = articles[articleId];
        return (a.priceUsdc, a.publisher, a.publisher != address(0) && a.publisherActive && !a.ownerPaused);
    }

    function articleIdFromString(string calldata slug) external pure returns (bytes32) {
        return keccak256(bytes(slug));
    }

    // -------------------------------------------------------------- internal

    function _publisherOf(bytes32 articleId) internal view returns (address publisher) {
        publisher = articles[articleId].publisher;
        if (publisher == address(0)) revert ArticleNotFound();
    }

    function _checkPrice(uint256 priceUsdc) internal pure {
        if (priceUsdc == 0 || priceUsdc > type(uint96).max) revert InvalidPrice();
    }

    function _setPrice(bytes32 articleId, uint256 priceUsdc) internal {
        _checkPrice(priceUsdc);
        articles[articleId].priceUsdc = uint96(priceUsdc);
        emit ArticleUpdated(articleId, priceUsdc);
    }

    function _useSignature(address signer, bytes32 structHash, uint256 deadline, bytes calldata signature) internal {
        if (block.timestamp > deadline) revert Expired();
        if (_recover(_hashTypedData(structHash), signature) != signer) revert BadSignature();
        nonces[signer]++;
    }
}
