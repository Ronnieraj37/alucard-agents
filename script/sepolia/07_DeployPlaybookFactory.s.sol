// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Built during ETHGlobal Agentic Markets (not part of the contracts reviewed for the UHI11 hookathon).

import {Script, console} from "forge-std/Script.sol";
import {ConditionalOrders} from "../../src/ConditionalOrders.sol";
import {PlaybookFactory, PlaybookVault} from "../../src/agents/PlaybookVault.sol";
import {Net} from "./Net.sol";

/// @notice Deploys the PlaybookVault implementation and the PlaybookFactory that clones it, next to this chain's
/// ConditionalOrders (from <chain>-core.json), and writes deployments/<chain>-agents.json. The core contracts are not
/// touched. Two transactions: Ethereum Sepolia charges ~1,540 gas per byte of new code, so the vault (about 9 KB) and
/// the factory cannot be deployed in one transaction under the 16.7M gas cap (EIP-7825). Forge's local estimate does
/// not know that pricing: broadcast with --skip-simulation so each limit is the node's own estimate.
///   forge script script/sepolia/07_DeployPlaybookFactory.s.sol --rpc-url $RPC --private-key $PRIVATE_KEY --broadcast --skip-simulation
contract DeployPlaybookFactory is Script {
    function run() external {
        string memory core = vm.readFile(Net.file(block.chainid, "./deployments", "core"));
        ConditionalOrders orders = ConditionalOrders(payable(vm.parseJsonAddress(core, ".conditionalOrders")));
        require(address(orders.rules()) == vm.parseJsonAddress(core, ".rules"), "core file does not match the chain");

        vm.startBroadcast();
        PlaybookVault impl = new PlaybookVault(orders);
        PlaybookFactory f = new PlaybookFactory(orders, impl);
        vm.stopBroadcast();

        vm.serializeAddress("agents", "playbookVaultImplementation", address(impl));
        string memory j = vm.serializeAddress("agents", "playbookFactory", address(f));
        j = vm.serializeUint("agents", "playbookFactoryBlock", block.number);
        vm.writeJson(j, Net.file(block.chainid, vm.envOr("AGENTS_DIR", string("./deployments")), "agents"));
        console.log("PlaybookVault implementation", address(impl));
        console.log("PlaybookFactory", address(f));
    }
}
