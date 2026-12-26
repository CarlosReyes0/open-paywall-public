// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {UnlockDeployBase} from "./UnlockDeployBase.sol";
import {PaywallUnlock} from "../src/v2/PaywallUnlock.sol";
import {PaywallSubscription} from "../src/v2/PaywallSubscription.sol";

/// @notice Deploy the v2 USDC contracts with the Safe as owner from the start.
///   OWNER_SAFE  Safe multisig that owns both contracts (required).
///   RELAYER     Server wallet that sends signed registrations (required).
///   KEEPER      Server wallet that may send renewals (optional; zero = readers renew themselves).
///   USDC_TOKEN  Circle USDC on Monad (required).
/// The deployer key only pays gas; it has no role in either contract.
contract DeployV2 is UnlockDeployBase {
    function run() external {
        address safe = requireAddress("OWNER_SAFE");
        address relayer = requireAddress("RELAYER");
        address keeper = optionalAddress("KEEPER");
        address usdcToken = requireAddress("USDC_TOKEN");
        require(safe.code.length > 0, "OWNER_SAFE must be a deployed Safe");
        require(usdcToken.code.length > 0, "USDC_TOKEN has no code");

        startDeployerBroadcast();
        PaywallUnlock unlock = new PaywallUnlock(usdcToken, safe, relayer);
        PaywallSubscription sub = new PaywallSubscription(usdcToken, safe, keeper);
        vm.stopBroadcast();

        console2.log("PaywallUnlock:", address(unlock));
        console2.log("PaywallSubscription:", address(sub));
        console2.log("Owner (Safe):", safe);
    }
}
