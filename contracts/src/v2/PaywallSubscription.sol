// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {OwnedV2, SafeTransfer} from "./Common.sol";

/**
 * @title PaywallSubscription (v2, USDC only)
 * @notice Monthly USDC subscription from a reader to one writer.
 *
 *  - The reader sets the most they will pay per month (`maxPrice`). A renewal at a
 *    higher plan price reverts; the writer can't raise what a subscriber pays.
 *  - Only the reader or the keeper (a server wallet the owner sets) can renew,
 *    and only from 1 day before the period ends until GRACE after it ends.
 *  - Cancel stops future renewals; access lasts until the paid period ends.
 *  - The contract never holds USDC: payments move straight from reader to writer.
 *  - The owner (a Safe) only sets the keeper. It cannot move funds or change plans.
 */
contract PaywallSubscription is OwnedV2 {
    uint256 public constant PERIOD = 30 days;
    uint256 public constant RENEW_EARLY = 1 days;
    uint256 public constant GRACE = 3 days;

    struct Plan {
        uint96 priceUsdc;
        bool offered;
    }

    struct Sub {
        uint64 expiresAt;
        uint96 maxPrice;
        bool canceled;
    }

    address public immutable usdc;
    address public keeper;

    mapping(address => Plan) public plans;
    /// writer => reader => subscription
    mapping(address => mapping(address => Sub)) public subs;

    event PlanSet(address indexed writer, uint256 priceUsdc);
    event Subscribed(address indexed reader, address indexed writer, uint256 amount, uint256 expiresAt, uint256 maxPrice);
    event Renewed(address indexed reader, address indexed writer, uint256 amount, uint256 expiresAt);
    event Canceled(address indexed reader, address indexed writer, uint256 expiresAt);
    event MaxPriceSet(address indexed reader, address indexed writer, uint256 maxPrice);
    event KeeperUpdated(address indexed previousKeeper, address indexed newKeeper);

    error InvalidPrice();
    error PlanNotOffered();
    error AlreadyActive();
    error NotSubscribed();
    error NotReaderOrKeeper();
    error OutsideRenewWindow();
    error PriceAboveMax(uint256 price, uint256 maxPrice);

    constructor(address usdcToken, address initialOwner, address initialKeeper)
        OwnedV2(initialOwner, "Open Paywall Subscription")
    {
        if (usdcToken == address(0)) revert InvalidAddress();
        usdc = usdcToken;
        keeper = initialKeeper;
        emit KeeperUpdated(address(0), initialKeeper);
    }

    function setKeeper(address newKeeper) external onlyOwner {
        emit KeeperUpdated(keeper, newKeeper);
        keeper = newKeeper;
    }

    /// @notice Writer sets their monthly price. 0 stops offering new subscriptions and renewals.
    function setPlan(uint256 priceUsdc) external {
        if (priceUsdc > type(uint96).max) revert InvalidPrice();
        plans[msg.sender] = Plan({priceUsdc: uint96(priceUsdc), offered: priceUsdc != 0});
        emit PlanSet(msg.sender, priceUsdc);
    }

    /// @notice Pay the first month. `maxPrice` caps every later renewal.
    function subscribe(address writer, uint256 maxPrice) external {
        if (writer == address(0)) revert InvalidAddress();
        if (maxPrice > type(uint96).max) revert InvalidPrice();
        Plan memory plan = plans[writer];
        if (!plan.offered) revert PlanNotOffered();
        if (plan.priceUsdc > maxPrice) revert PriceAboveMax(plan.priceUsdc, maxPrice);
        if (hasActiveSubscription(msg.sender, writer)) revert AlreadyActive();

        uint64 expiresAt = uint64(block.timestamp + PERIOD);
        subs[writer][msg.sender] = Sub({expiresAt: expiresAt, maxPrice: uint96(maxPrice), canceled: false});
        SafeTransfer.transferFrom(usdc, msg.sender, writer, plan.priceUsdc);
        emit Subscribed(msg.sender, writer, plan.priceUsdc, expiresAt, maxPrice);
    }

    /// @notice Charge the next month. Reader or keeper only, inside the renew window.
    function renew(address writer, address reader) external {
        if (msg.sender != reader && (msg.sender != keeper || keeper == address(0))) revert NotReaderOrKeeper();
        Sub storage sub = subs[writer][reader];
        if (sub.expiresAt == 0 || sub.canceled) revert NotSubscribed();
        if (block.timestamp + RENEW_EARLY < sub.expiresAt || block.timestamp > sub.expiresAt + GRACE) {
            revert OutsideRenewWindow();
        }
        Plan memory plan = plans[writer];
        if (!plan.offered) revert PlanNotOffered();
        if (plan.priceUsdc > sub.maxPrice) revert PriceAboveMax(plan.priceUsdc, sub.maxPrice);

        uint256 base = block.timestamp > sub.expiresAt ? block.timestamp : sub.expiresAt;
        uint64 expiresAt = uint64(base + PERIOD);
        sub.expiresAt = expiresAt;
        SafeTransfer.transferFrom(usdc, reader, writer, plan.priceUsdc);
        emit Renewed(reader, writer, plan.priceUsdc, expiresAt);
    }

    /// @notice Reader changes their cap, for example to accept a writer's new price.
    function setMaxPrice(address writer, uint256 maxPrice) external {
        if (maxPrice > type(uint96).max) revert InvalidPrice();
        Sub storage sub = subs[writer][msg.sender];
        if (sub.expiresAt == 0) revert NotSubscribed();
        sub.maxPrice = uint96(maxPrice);
        emit MaxPriceSet(msg.sender, writer, maxPrice);
    }

    /// @notice Stop renewals. Access lasts until the paid period ends.
    function cancel(address writer) external {
        Sub storage sub = subs[writer][msg.sender];
        if (sub.expiresAt == 0 || sub.canceled) revert NotSubscribed();
        sub.canceled = true;
        emit Canceled(msg.sender, writer, sub.expiresAt);
    }

    function hasActiveSubscription(address reader, address writer) public view returns (bool) {
        return subs[writer][reader].expiresAt > block.timestamp;
    }

    function getPlan(address writer) external view returns (uint256 priceUsdc, bool offered) {
        Plan memory plan = plans[writer];
        return (plan.priceUsdc, plan.offered);
    }
}
