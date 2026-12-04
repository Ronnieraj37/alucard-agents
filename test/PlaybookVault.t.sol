// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Built during ETHGlobal Agentic Markets. Written from what an LP who hands an agent a playbook should expect.

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {EasyPosm} from "./utils/libraries/EasyPosm.sol";
import {RuleSetup} from "./utils/RuleSetup.sol";
import {ConditionalOrders} from "../src/ConditionalOrders.sol";
import {OrderState} from "../src/libraries/OrderState.sol";
import {PlaybookFactory, PlaybookVault} from "../src/agents/PlaybookVault.sol";

contract PlaybookVaultTest is RuleSetup {
    using EasyPosm for IPositionManager;

    PlaybookFactory factory;
    address agent = makeAddr("agent");
    address stranger = makeAddr("stranger");
    uint32 constant COOLDOWN = 1 hours;

    function setUp() public override {
        super.setUp();
        factory = new PlaybookFactory(orders, new PlaybookVault(orders));
        for (uint256 i; i < 2; ++i) {
            MockERC20 t = MockERC20(Currency.unwrap(i == 0 ? currency0 : currency1));
            vm.prank(alice);
            t.approve(address(factory), type(uint256).max);
        }
    }

    // ---------------------------------------------------------------- the book

    /// 0: exit both ways when the price leaves the range. 1: a tighter stop at tick -300, take profit at the top.
    /// 2: a stop at -300 that must hold for 30 minutes first.
    function _book() internal pure returns (PlaybookVault.Strategy[] memory b) {
        b = new PlaybookVault.Strategy[](3);
        b[0] = _strategy(_exit(OrderState.CHECK_EDGE, 0), _exit(OrderState.CHECK_EDGE, 0), 50);
        b[1] = _strategy(_exit(OrderState.CHECK_TICK, -300), _exit(OrderState.CHECK_EDGE, 0), 50);
        OrderState.Side memory held = _exit(OrderState.CHECK_TICK, -300);
        held.holdMinutes = 30;
        b[2] = _strategy(held, _off(), 20);
    }

    function _strategy(OrderState.Side memory lo, OrderState.Side memory up, uint8 fee)
        internal
        pure
        returns (PlaybookVault.Strategy memory)
    {
        return PlaybookVault.Strategy({keeperFeeBps: fee, maxSlippage: 50, lower: _w(lo), upper: _w(up), condition: address(0)});
    }

    function _openParams() internal view returns (ConditionalOrders.CreateParams memory p) {
        p = _params(_off(), _off()); // the vault writes the book's first strategy in
        p.amount0Max = 2e18;
        p.amount1Max = 2e18;
    }

    function _open(PlaybookVault.Strategy[] memory b, uint8 perDay) internal returns (PlaybookVault v, uint256 id) {
        vm.prank(alice);
        (v, id) = factory.create(agent, COOLDOWN, perDay, b, _openParams());
    }

    function _open() internal returns (PlaybookVault v, uint256 id) {
        return _open(_book(), 3);
    }

    function _sidesAre(uint256 id, PlaybookVault.Strategy memory s) internal view returns (bool) {
        (OrderState.Side memory lo, OrderState.Side memory up) = _state(id);
        OrderState.Side memory wantLo = OrderState.decodeSide(s.lower);
        OrderState.Side memory wantUp = OrderState.decodeSide(s.upper);
        return lo.checker == wantLo.checker && lo.value == wantLo.value && lo.holdMinutes == wantLo.holdMinutes
            && up.checker == wantUp.checker && up.value == wantUp.value && orders.getOrder(id).keeperFeeBps == s.keeperFeeBps;
    }

    // ---------------------------------------------------------------- opening

    function test_openingRunsTheFirstStrategyAndReturnsWhatTheOrderDidNotTake() public {
        uint256 b0 = _bal(currency0, alice);
        uint256 b1 = _bal(currency1, alice);
        (PlaybookVault v, uint256 id) = _open();

        assertEq(orders.getOrder(id).owner, address(v), "the vault owns the order");
        assertEq(_liquidity(id), 10e18);
        assertTrue(_sidesAre(id, _book()[0]), "the book's first strategy is live");
        assertEq(v.current(), 0);
        assertEq(v.owner(), alice);
        assertEq(_bal(currency0, address(v)), 0, "the vault keeps nothing back");
        assertEq(_bal(currency1, address(v)), 0);
        // alice paid exactly what the position holds, no more
        (uint256 a0, uint256 a1) = rules.orderAmounts(orders, id);
        assertApproxEqAbs(b0 - _bal(currency0, alice), a0, 2);
        assertApproxEqAbs(b1 - _bal(currency1, alice), a1, 2);
        assertEq(factory.vaultsOf(alice)[0], address(v));
    }

    function test_theVaultKeepsItsPoolAfterTheOrderCloses() public {
        (PlaybookVault v, uint256 id) = _open();
        uint24 pool = orders.getOrder(id).poolIndex;
        assertEq(v.poolIndex(), pool);
        vm.prank(alice);
        v.cancel(alice);
        assertEq(orders.getOrder(id).poolIndex, 0, "the order is gone");
        assertEq(v.poolIndex(), pool, "the vault still says which pool it was");
    }

    function test_nobodyButTheFactoryOpensAVault() public {
        (PlaybookVault v,) = _open();
        vm.prank(alice);
        vm.expectRevert(PlaybookVault.NotFactory.selector);
        v.open(_openParams());
    }

    function test_aVaultIsSetUpOnceAndOnlyItsMakerOpensIt() public {
        (PlaybookVault v,) = _open();
        assertEq(v.factory(), address(factory));
        assertEq(v.cooldown(), COOLDOWN);
        assertEq(v.maxSwitchesPerDay(), 3);
        // nobody can set it up again, to take it over or change its limits
        vm.prank(stranger);
        vm.expectRevert(PlaybookVault.AlreadyInitialized.selector);
        v.initialize(stranger, stranger, 10 minutes, 24, _book());
        vm.prank(address(factory));
        vm.expectRevert(PlaybookVault.AlreadyInitialized.selector);
        v.initialize(stranger, stranger, 10 minutes, 24, _book());
        assertEq(v.owner(), alice);
        assertEq(v.agent(), agent);
    }

    function test_theSharedImplementationCanNeverBeUsed() public {
        PlaybookVault impl = factory.implementation();
        vm.startPrank(stranger);
        vm.expectRevert(PlaybookVault.AlreadyInitialized.selector);
        impl.initialize(stranger, stranger, 10 minutes, 24, _book());
        vm.expectRevert(PlaybookVault.NotFactory.selector);
        impl.open(_openParams());
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        impl.setAgent(stranger);
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        impl.cancel(stranger);
        vm.expectRevert(PlaybookVault.NotAgent.selector);
        impl.switchTo(1);
        vm.stopPrank();
    }

    function test_theFactoryOnlyTakesALockedImplementationForItsOrders() public {
        PlaybookVault impl = factory.implementation();
        vm.expectRevert(PlaybookFactory.WrongImplementation.selector);
        new PlaybookFactory(ConditionalOrders(payable(makeAddr("other orders"))), impl);
    }

    function test_eachVaultKeepsItsOwnBookLimitsAndOwner() public {
        (PlaybookVault v1, uint256 id1) = _open(_book(), 3);
        PlaybookVault.Strategy[] memory two = new PlaybookVault.Strategy[](2);
        (two[0], two[1]) = (_book()[1], _book()[0]);
        (PlaybookVault v2, uint256 id2) = _open(two, 7);
        assertTrue(address(v1) != address(v2));
        assertEq(v1.bookLength(), 3);
        assertEq(v2.bookLength(), 2);
        assertEq(v2.maxSwitchesPerDay(), 7);
        assertTrue(_sidesAre(id1, _book()[0]));
        assertTrue(_sidesAre(id2, _book()[1]), "the second vault runs its own first strategy");
        assertEq(factory.vaultsOf(alice).length, 2);
        // the agent of one vault switching it leaves the other alone
        skip(COOLDOWN);
        vm.prank(agent);
        v2.switchTo(1);
        assertTrue(_sidesAre(id2, _book()[0]));
        assertTrue(_sidesAre(id1, _book()[0]));
        assertEq(v1.current(), 0);
    }

    function test_openingAPlaybookCostsLittleMoreThanTheOrder() public {
        // a vault is a 45-byte clone, not a new copy of the vault's code
        vm.prank(alice);
        uint256 g = gasleft();
        factory.create(agent, COOLDOWN, 3, _book(), _openParams());
        g -= gasleft();
        assertLt(g, 1_200_000, "gas to open a 3-strategy playbook");
        assertEq(address(factory.vaultsOf(alice)[0]).code.length, 45);
    }

    function test_aBookMustOfferAChoice() public {
        PlaybookVault.Strategy[] memory one = new PlaybookVault.Strategy[](1);
        one[0] = _book()[0];
        vm.prank(alice);
        vm.expectRevert(PlaybookVault.BadBook.selector);
        factory.create(agent, COOLDOWN, 3, one, _openParams());
    }

    function test_twoLegStrategiesAreNotOffered() public {
        ConditionalOrders.CreateParams memory p = _openParams();
        p.away = OrderState.Leg({poolIndex: 1, kind: OrderState.LEG_IDLE, a: 0, b: 0});
        vm.prank(alice);
        vm.expectRevert(PlaybookVault.TwoLegsNotSupported.selector);
        factory.create(agent, COOLDOWN, 3, _book(), p);
    }

    // ---------------------------------------------------------------- the agent

    function test_theAgentSwitchesToAnApprovedStrategyAndNoTokenMoves() public {
        (PlaybookVault v, uint256 id) = _open();
        (uint256 a0, uint256 a1) = rules.orderAmounts(orders, id);
        uint256 alice0 = _bal(currency0, alice);
        _wait(COOLDOWN);

        vm.prank(agent);
        v.switchTo(1);

        assertTrue(_sidesAre(id, _book()[1]), "strategy 1 is live");
        assertEq(v.current(), 1);
        assertEq(_liquidity(id), 10e18, "the position is untouched");
        (uint256 b0, uint256 b1) = rules.orderAmounts(orders, id);
        assertEq(b0, a0);
        assertEq(b1, a1);
        assertEq(_bal(currency0, alice), alice0);
        assertEq(_bal(currency0, agent), 0, "the agent gets nothing");
        assertEq(_bal(currency1, agent), 0);
        assertEq(orders.getOrder(id).expiry, v.expiry(), "the expiry stays the owner's");
    }

    function test_theAgentCannotPickAStrategyOutsideTheBook() public {
        (PlaybookVault v,) = _open();
        _wait(COOLDOWN);
        vm.prank(agent);
        vm.expectRevert(PlaybookVault.UnknownStrategy.selector);
        v.switchTo(3);
    }

    function test_theAgentCannotWriteARuleOrChangeTheAgent() public {
        (PlaybookVault v, uint256 id) = _open();
        ConditionalOrders.UpdateParams memory mine = ConditionalOrders.UpdateParams({
            expiry: uint32(_now() + 365 days),
            keeperFeeBps: 100,
            maxSlippage: 255,
            lower: _w(_exit(OrderState.CHECK_TICK, -60)),
            upper: _w(_off()),
            condition: address(0)
        });
        vm.startPrank(agent);
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        v.ownerSetRule(mine);
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        v.ownerSwitch(1);
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        v.setAgent(agent);
        vm.expectRevert(ConditionalOrders.NotOwner.selector);
        orders.updateOrder(id, mine); // and not around the vault either
        vm.stopPrank();
        assertTrue(_sidesAre(id, _book()[0]));
    }

    function test_theAgentCannotTakeTheMoney() public {
        (PlaybookVault v, uint256 id) = _open();
        vm.startPrank(agent);
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        v.cancel(agent);
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        v.sweep(currency0, agent);
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        v.withdrawOwed(currency0, agent);
        vm.expectRevert(ConditionalOrders.NotOwner.selector);
        orders.cancel(id);
        vm.stopPrank();
        assertEq(_liquidity(id), 10e18);
    }

    function test_aStrangerCannotSwitch() public {
        (PlaybookVault v,) = _open();
        _wait(COOLDOWN);
        vm.prank(stranger);
        vm.expectRevert(PlaybookVault.NotAgent.selector);
        v.switchTo(1);
    }

    function test_theAgentWaitsOutTheCooldown() public {
        (PlaybookVault v,) = _open();
        // not straight after opening either: the owner's first choice gets a full cooldown
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(PlaybookVault.CoolingDown.selector, _now() + COOLDOWN));
        v.switchTo(1);

        _wait(COOLDOWN);
        vm.prank(agent);
        v.switchTo(1);
        _wait(COOLDOWN - 1);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(PlaybookVault.CoolingDown.selector, _now() + 1));
        v.switchTo(0);
        _wait(1);
        vm.prank(agent);
        v.switchTo(0);
        assertEq(v.current(), 0);
    }

    function test_theAgentStopsAtTheDailyLimitAndGetsItBackTheNextDay() public {
        (PlaybookVault v,) = _open(_book(), 2);
        // start at the beginning of a UTC day so the switches below fall on the same day
        vm.warp((_now() / 1 days + 1) * 1 days);
        vm.startPrank(agent);
        v.switchTo(1);
        _wait(COOLDOWN);
        v.switchTo(0);
        _wait(COOLDOWN);
        (, uint8 left) = v.agentAllowance();
        assertEq(left, 0);
        vm.expectRevert(PlaybookVault.DailyLimit.selector);
        v.switchTo(1);

        vm.warp((_now() / 1 days + 1) * 1 days);
        v.switchTo(1);
        vm.stopPrank();
        assertEq(v.current(), 1);
    }

    function test_switchingToTheLiveStrategyIsRefused() public {
        (PlaybookVault v,) = _open();
        _wait(COOLDOWN);
        vm.prank(agent);
        vm.expectRevert(PlaybookVault.SameStrategy.selector);
        v.switchTo(0); // it would only restart the holds and use up a switch
    }

    // ---------------------------------------------------------------- a strategy that is acting

    /// A stop with no hold runs at the next keeper call once the price is past it. An agent watching the same price
    /// must not be able to swap it for a looser approved stop in between: once the live strategy says act, it acts.
    function test_theAgentCannotDodgeAStopThatIsAlreadyTrue() public {
        PlaybookVault.Strategy[] memory b = new PlaybookVault.Strategy[](2);
        b[0] = _strategy(_exit(OrderState.CHECK_TICK, -300), _off(), 20);
        b[1] = _strategy(_exit(OrderState.CHECK_TICK, -6000), _off(), 20); // a much looser stop, also approved
        (PlaybookVault v, uint256 id) = _open(b, 24);
        _wait(COOLDOWN);
        _swap(true, 3e18);
        assertLt(_tick(), -300);
        _settle();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(PlaybookVault.StrategyActing.selector, false));
        v.switchTo(1);
        _run(id, false);
        assertEq(orders.getOrder(id).owner, address(0), "the stop ran");
    }

    /// A stop that must hold for 30 minutes, already counting: the agent cannot restart its clock by switching.
    function test_theAgentCannotInterruptAHoldThatIsCounting() public {
        PlaybookVault.Strategy[] memory b = new PlaybookVault.Strategy[](2);
        OrderState.Side memory held = _exit(OrderState.CHECK_TICK, -300);
        held.holdMinutes = 30;
        b[0] = _strategy(held, _off(), 20);
        b[1] = _strategy(held, _off(), 30); // the same stop, another keeper fee
        (PlaybookVault v, uint256 id) = _open(b, 24);
        _wait(COOLDOWN);
        _swap(true, 3e18);
        _settle();
        vm.prank(keeper);
        orders.poke(id, false); // a keeper sees the condition true: the hold starts
        _wait(29 minutes);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(PlaybookVault.StrategyActing.selector, false));
        v.switchTo(1); // just before it could run
        _wait(2 minutes);
        _run(id, false);
        assertEq(orders.getOrder(id).owner, address(0), "the stop ran on its first hold");
    }

    /// Once the condition is false again (the price came back, and a keeper saw it), the agent may switch.
    function test_whenTheConditionIsFalseAgainTheAgentMaySwitch() public {
        PlaybookVault.Strategy[] memory b = new PlaybookVault.Strategy[](2);
        OrderState.Side memory held = _exit(OrderState.CHECK_TICK, -300);
        held.holdMinutes = 30;
        b[0] = _strategy(held, _off(), 20);
        b[1] = _strategy(_exit(OrderState.CHECK_TICK, -600), _off(), 20);
        (PlaybookVault v, uint256 id) = _open(b, 24);
        _wait(COOLDOWN);
        _swap(true, 3e18);
        _settle();
        vm.prank(keeper);
        orders.poke(id, false);
        _swap(false, 3e18); // back above -300
        assertGt(_tick(), -300);
        _settle();
        vm.prank(keeper);
        orders.poke(id, false); // the hold is forgotten
        assertEq(orders.armedAt(id, false), 0);
        vm.prank(agent);
        v.switchTo(1);
        assertTrue(_sidesAre(id, b[1]));
    }

    /// A hold longer than the cooldown is fine: the agent cannot interrupt it while it counts, so the cooldown does
    /// not need to cover it.
    function test_aHoldLongerThanTheCooldownIsAllowedAndStillRuns() public {
        PlaybookVault.Strategy[] memory b = new PlaybookVault.Strategy[](2);
        OrderState.Side memory held = _exit(OrderState.CHECK_TICK, -300);
        held.holdMinutes = 240;
        b[0] = _strategy(held, _off(), 20);
        b[1] = _strategy(_exit(OrderState.CHECK_TICK, -6000), _off(), 20);
        vm.prank(alice);
        (PlaybookVault v, uint256 id) = factory.create(agent, 20 minutes, 24, b, _openParams());
        _wait(20 minutes);
        _swap(true, 3e18);
        _settle();
        vm.prank(keeper);
        orders.poke(id, false);
        for (uint256 i; i < 7; ++i) {
            _wait(30 minutes);
            vm.prank(agent);
            vm.expectRevert(abi.encodeWithSelector(PlaybookVault.StrategyActing.selector, false));
            v.switchTo(1);
        }
        _wait(30 minutes);
        _run(id, false);
        assertEq(orders.getOrder(id).owner, address(0), "the four-hour stop ran");
    }

    /// The owner's own rule is the owner's decision: the agent must not be able to replace it with a book strategy.
    /// Setting a rule by hand takes the agent off; handing it back lets it switch to any book strategy again.
    function test_aRuleTheOwnerSetsByHandTakesTheAgentOff() public {
        (PlaybookVault v, uint256 id) = _open();
        ConditionalOrders.UpdateParams memory own = ConditionalOrders.UpdateParams({
            expiry: uint32(_now() + 90 days),
            keeperFeeBps: 10,
            maxSlippage: 20,
            lower: _w(_exit(OrderState.CHECK_TICK, -480)),
            upper: _w(_off()),
            condition: address(0)
        });
        vm.prank(alice);
        v.ownerSetRule(own);
        assertEq(v.agent(), address(0), "the agent is off");
        _wait(COOLDOWN);
        vm.prank(agent);
        vm.expectRevert(PlaybookVault.NotAgent.selector);
        v.switchTo(1);
        (OrderState.Side memory lo,) = _state(id);
        assertEq(lo.value, -480, "the owner's rule is still live");

        vm.prank(alice);
        v.setAgent(agent);
        vm.prank(agent);
        v.switchTo(0); // the book's first strategy is not live any more, so this is a real switch
        assertTrue(_sidesAre(id, _book()[0]));
    }

    /// Every strategy in the book is checked when the vault opens, not the first time the agent reaches for it.
    function test_aBookWithABrokenStrategyIsRefusedAtOpening() public {
        PlaybookVault.Strategy[] memory b = _book();
        OrderState.Side memory broken = _exit(OrderState.CHECK_TICK, -300);
        broken.actions = 0; // a condition with nothing to do
        b[2] = _strategy(broken, _off(), 20);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PlaybookVault.BadStrategy.selector, 2));
        factory.create(agent, COOLDOWN, 3, b, _openParams());

        b = _book();
        b[2] = _strategy(_off(), _off(), 20); // nothing at all
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PlaybookVault.BadStrategy.selector, 2));
        factory.create(agent, COOLDOWN, 3, b, _openParams());

        b = _book();
        b[1].condition = makeAddr("no code here");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PlaybookVault.BadStrategy.selector, 1));
        factory.create(agent, COOLDOWN, 3, b, _openParams());
    }

    /// The same on the way up: a take-profit that is true keeps the agent from switching until it has run.
    function test_aTakeProfitThatIsTrueAlsoKeepsTheAgentOut() public {
        (PlaybookVault v, uint256 id) = _open(); // book 0 exits both ways when the price leaves the range
        _wait(COOLDOWN);
        _swap(false, 5e18); // above the range
        _settle();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(PlaybookVault.StrategyActing.selector, true));
        v.switchTo(1);
        _run(id, true);
        assertEq(orders.getOrder(id).owner, address(0), "the take-profit ran");
    }

    /// Random markets and random asks: whenever a side of the live strategy is true or holding, the agent's switch is
    /// refused with StrategyActing; whenever a switch goes through, the new rule is the book entry asked for.
    function testFuzz_aSwitchNeverLandsWhileTheLiveStrategyActs(int8[8] calldata moves, uint8[8] calldata picks) public {
        PlaybookVault.Strategy[] memory b = new PlaybookVault.Strategy[](3);
        OrderState.Side memory held = _exit(OrderState.CHECK_TICK, -300);
        held.holdMinutes = 30;
        b[0] = _strategy(_exit(OrderState.CHECK_TICK, -600), _exit(OrderState.CHECK_TICK, 600), 20);
        b[1] = _strategy(held, _off(), 20);
        b[2] = _strategy(_exit(OrderState.CHECK_TICK, -1200), _off(), 20);
        (PlaybookVault v, uint256 id) = _open(b, 24);
        for (uint256 i; i < 8; ++i) {
            if (orders.getOrder(id).owner == address(0)) break; // a stop ran
            if (moves[i] != 0) _swap(moves[i] < 0, uint256(uint16(moves[i] < 0 ? -int16(moves[i]) : int16(moves[i]))) * 2e16);
            _wait(COOLDOWN);
            if (i % 2 == 0) {
                vm.prank(keeper);
                try orders.poke(id, false) {} catch {}
            }
            ConditionalOrders.Order memory o = orders.getOrder(id);
            bool acting;
            for (uint256 k; k < 2; ++k) {
                acting = acting || orders.armedAt(id, k == 1) != 0
                    || rules.met(address(orders), id, o.poolIndex, o.lowerState, o.upperState, k == 1);
            }
            uint8 to = picks[i] % 3;
            vm.prank(agent);
            try v.switchTo(to) {
                assertFalse(acting, "a switch landed while the live strategy was acting");
                assertTrue(_sidesAre(id, b[to]));
            } catch (bytes memory err) {
                if (acting) assertEq(bytes4(err), PlaybookVault.StrategyActing.selector);
            }
        }
    }

    /// Whatever the agent asks for, and whenever: the live rule is always one the owner approved, and no token leaves
    /// the position or the vault.
    function testFuzz_theAgentOnlyEverLandsOnTheBook(uint8[6] calldata picks, uint32[6] calldata waits) public {
        (PlaybookVault v, uint256 id) = _open(_book(), 24);
        PlaybookVault.Strategy[] memory b = _book();
        (uint256 a0, uint256 a1) = rules.orderAmounts(orders, id);
        for (uint256 i; i < 6; ++i) {
            _wait(uint256(waits[i]) % (3 hours));
            vm.prank(agent);
            try v.switchTo(picks[i]) {
                assertLt(picks[i], b.length);
                assertTrue(_sidesAre(id, b[picks[i]]));
            } catch {}
            assertTrue(_sidesAre(id, b[v.current()]), "the live rule is the book entry the vault says");
        }
        (uint256 c0, uint256 c1) = rules.orderAmounts(orders, id);
        assertApproxEqAbs(c0, a0, 2);
        assertApproxEqAbs(c1, a1, 2);
        assertEq(_bal(currency0, address(v)) + _bal(currency1, address(v)), 0);
    }

    // ---------------------------------------------------------------- the owner

    function test_theOwnerRemovesTheAgentAtOnce() public {
        (PlaybookVault v,) = _open();
        vm.prank(alice);
        v.setAgent(address(0));
        _wait(COOLDOWN);
        vm.prank(agent);
        vm.expectRevert(PlaybookVault.NotAgent.selector);
        v.switchTo(1);
    }

    function test_theOwnerSwitchesWithoutLimitsAndSetsAnyRule() public {
        (PlaybookVault v, uint256 id) = _open();
        vm.startPrank(alice);
        v.ownerSwitch(2);
        v.ownerSwitch(1); // no cooldown for the owner
        assertTrue(_sidesAre(id, _book()[1]));
        ConditionalOrders.UpdateParams memory own = ConditionalOrders.UpdateParams({
            expiry: uint32(_now() + 90 days),
            keeperFeeBps: 10,
            maxSlippage: 20,
            lower: _w(_exit(OrderState.CHECK_TICK, -480)),
            upper: _w(_off()),
            condition: address(0)
        });
        v.ownerSetRule(own);
        vm.stopPrank();
        (OrderState.Side memory lo,) = _state(id);
        assertEq(lo.value, -480);
        assertEq(v.expiry(), own.expiry);
        assertEq(orders.getOrder(id).expiry, own.expiry);
    }

    function test_theOwnerCancelsAnyTimeAndGetsEverythingBack() public {
        uint256 b0 = _bal(currency0, alice);
        uint256 b1 = _bal(currency1, alice);
        (PlaybookVault v, uint256 id) = _open();
        vm.prank(alice);
        v.cancel(alice);
        assertEq(orders.getOrder(id).owner, address(0), "the order is closed");
        assertApproxEqAbs(_bal(currency0, alice), b0, 4);
        assertApproxEqAbs(_bal(currency1, alice), b1, 4);
        assertEq(_bal(currency0, address(v)), 0);
        assertEq(_bal(currency1, address(v)), 0);
    }

    /// A step that runs pays the vault; only the owner can take it out, and a later cancel sends it too.
    function test_aStepsPayoutIsTheOwners() public {
        (PlaybookVault v, uint256 id) = _open();
        _swap(true, 5e18); // the price falls out of the range
        _settle();
        _run(id, false);
        assertEq(orders.getOrder(id).owner, address(0), "the exit closed the order");
        uint256 held1 = _bal(currency1, address(v)) + _bal(currency0, address(v));
        assertGt(held1, 0, "the payout is in the vault");

        vm.prank(agent);
        vm.expectRevert(PlaybookVault.NotOwner.selector);
        v.sweep(currency0, agent);

        uint256 before0 = _bal(currency0, alice);
        uint256 before1 = _bal(currency1, alice);
        vm.prank(alice);
        v.cancel(alice); // already closed: just sends what is here
        assertEq(_bal(currency0, alice) + _bal(currency1, alice) - before0 - before1, held1);
        assertEq(_bal(currency0, address(v)) + _bal(currency1, address(v)), 0);
    }

    function test_afterTheOrderClosesTheAgentCanNoLongerSwitch() public {
        (PlaybookVault v, uint256 id) = _open();
        vm.prank(alice);
        v.cancel(alice);
        _wait(COOLDOWN);
        vm.prank(agent);
        vm.expectRevert(ConditionalOrders.UnknownOrder.selector);
        v.switchTo(1);
        assertEq(orders.getOrder(id).owner, address(0));
    }

    // ---------------------------------------------------------------- native ETH

    function test_nativeEthOpensAndComesBack() public {
        ConditionalOrders.CreateParams memory p = _openParams();
        p.key = _ethPool();
        p.amount0Max = 2e18;
        vm.deal(alice, 10 ether);
        uint256 eth = alice.balance;
        uint256 b1 = _bal(currency1, alice);
        vm.prank(alice);
        (PlaybookVault v, uint256 id) = factory.create{value: 2 ether}(agent, COOLDOWN, 3, _book(), p);
        (uint256 a0,) = rules.orderAmounts(orders, id);
        assertApproxEqAbs(eth - alice.balance, a0, 2, "only what the position holds left alice's wallet");
        assertEq(address(v).balance, 0);
        vm.prank(alice);
        v.cancel(alice);
        assertApproxEqAbs(alice.balance, eth, 4);
        assertApproxEqAbs(_bal(currency1, alice), b1, 4);
    }

    receive() external payable {} // ETH refunds from the position manager

    /// @dev An ETH / token1 pool of the hook with full-range liquidity from this contract (as KeeperFee.t.sol makes it).
    function _ethPool() internal returns (PoolKey memory k) {
        k = PoolKey(Currency.wrap(address(0)), currency1, 3000, 60, IHooks(hook));
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
        vm.deal(address(this), 1_000 ether);
        positionManager.mint(
            k, TickMath.minUsableTick(60), TickMath.maxUsableTick(60), 100e18, 200 ether, type(uint256).max, address(this),
            type(uint256).max, Constants.ZERO_BYTES
        );
    }
}
