// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Built during ETHGlobal Agentic Markets (not part of the contracts reviewed for the UHI11 hookathon).

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ERC20} from "solmate/src/tokens/ERC20.sol";
import {SafeTransferLib} from "solmate/src/utils/SafeTransferLib.sol";
import {ConditionalOrders} from "../ConditionalOrders.sol";
import {OrderState} from "../libraries/OrderState.sol";
import {Rules} from "../Rules.sol";

/// @title PlaybookVault
/// @notice A liquidity provider's playbook: a few exact strategies the owner approved for one Uniswap v4 position, and an
/// agent allowed to switch the position between them. The agent can never write or change a strategy, move or take
/// tokens, change the expiry or the keeper fee beyond what an approved strategy says, or switch faster than the
/// cooldown or more often than the daily limit. The owner can do everything the agent can without those limits, replace
/// or remove the agent, cancel the position, and take every token out, at any time.
/// @dev One vault per playbook (made by PlaybookFactory as a minimal clone of one implementation, EIP-1167), so every
/// token it holds is its owner's. `orders` and `rules` are the implementation's immutables (the same for every vault);
/// everything per playbook is set once by initialize, which only the clone's maker can call, and never on the
/// implementation itself. The vault owns one
/// ConditionalOrders order; a switch is ConditionalOrders.updateOrder, which changes the live rule and leaves the
/// position and its tokens where they are. One-leg orders only: an approved strategy cannot move the money to another
/// pool.
///
/// The agent chooses which approved strategy is live before the market gets there, never after: while a side of the
/// live strategy is true, or its hold is counting, the agent cannot switch (StrategyActing), so a stop that has
/// triggered runs as approved. What a switch does restart: a trailing side measures from the price when its strategy
/// became live, so switching away and back lowers where a trailing stop sits. The cooldown and the daily limit bound
/// how often that can happen; the owner, who sees every switch (Switched), can remove the agent at once.
/// A side that is true but cannot run (its pool too far from Chainlink, say) also keeps the agent from switching
/// until it is false again; the owner can always switch.
contract PlaybookVault {
    using SafeTransferLib for ERC20;

    /// @notice One approved strategy: the order's rule, exactly as ConditionalOrders.UpdateParams takes it.
    struct Strategy {
        uint8 keeperFeeBps;
        uint8 maxSlippage;
        uint256 lower; // packed sides (OrderState.encodeSide)
        uint256 upper;
        address condition;
    }

    uint256 public constant MAX_STRATEGIES = 8;
    uint32 public constant MIN_COOLDOWN = 10 minutes;
    uint8 public constant MAX_SWITCHES_PER_DAY = 24;
    /// @notice `current` after the owner set a rule by hand: no book strategy is live.
    uint8 public constant OWN_RULE = type(uint8).max;

    ConditionalOrders public immutable orders;
    Rules public immutable rules;

    address public owner; // set once by initialize
    address public factory; // the clone's maker: only it may open the position
    uint32 public cooldown;
    uint8 public maxSwitchesPerDay;

    address public agent;
    uint256 public orderId; // 0 until opened
    Currency public currency0; // the position's tokens (one-leg orders stay in their pool)
    Currency public currency1;
    uint24 public poolIndex; // the position's pool (Rules' index), kept after the order closes
    uint32 public expiry;
    uint8 public current; // the approved strategy live now (index into the book), or OWN_RULE
    uint32 public lastSwitch;
    uint32 public day; // the UTC day switchesToday counts
    uint8 public switchesToday;
    Strategy[] internal _book;

    error NotOwner();
    error NotAgent();
    error NotFactory();
    error AlreadyInitialized();
    error AlreadyOpen();
    error NotOpen();
    error BadBook();
    error BadLimits();
    error BadStrategy(uint256 strategy);
    error StrategyActing(bool upper);
    error TwoLegsNotSupported();
    error UnknownStrategy();
    error SameStrategy();
    error CoolingDown(uint256 until);
    error DailyLimit();
    error EthTransferFailed();

    event Opened(uint256 indexed orderId, uint32 expiry);
    event Switched(uint8 indexed from, uint8 indexed to, address indexed by);
    event AgentSet(address indexed agent);
    event RuleSetByOwner(uint32 expiry);
    event Cancelled(uint256 indexed orderId);
    event Swept(Currency indexed currency, address indexed to, uint256 amount);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @notice The implementation every vault is a clone of. It is locked: it can never be initialized or opened.
    constructor(ConditionalOrders orders_) {
        orders = orders_;
        rules = orders_.rules();
        owner = address(this);
    }

    /// @notice Set up a new clone. Once only: the caller (the factory) becomes the only one that may open it.
    function initialize(
        address owner_,
        address agent_,
        uint32 cooldown_,
        uint8 maxSwitchesPerDay_,
        Strategy[] calldata book_
    ) external {
        if (owner != address(0)) revert AlreadyInitialized();
        if (owner_ == address(0)) revert NotOwner();
        if (book_.length < 2 || book_.length > MAX_STRATEGIES) revert BadBook();
        if (cooldown_ < MIN_COOLDOWN || maxSwitchesPerDay_ == 0 || maxSwitchesPerDay_ > MAX_SWITCHES_PER_DAY) {
            revert BadLimits();
        }
        for (uint256 i; i < book_.length; ++i) {
            _book.push(book_[i]);
        }
        (owner, factory, cooldown, maxSwitchesPerDay) = (owner_, msg.sender, cooldown_, maxSwitchesPerDay_);
        agent = agent_;
        emit AgentSet(agent_);
    }

    /// @dev Payouts of native ETH from the order arrive here (with a gas limit: keep this empty).
    receive() external payable {}

    // ---------------------------------------------------------------- opening

    /// @notice Open the position with the book's first strategy. Called by the factory once it has moved the owner's
    /// tokens here; whatever the order does not take goes straight back to the owner.
    function open(ConditionalOrders.CreateParams calldata p) external payable returns (uint256 id) {
        if (msg.sender != factory) revert NotFactory();
        if (orderId != 0) revert AlreadyOpen();
        if (p.home.kind != 0 || p.away.kind != 0) revert TwoLegsNotSupported();
        ConditionalOrders.CreateParams memory q = p;
        Strategy memory s = _book[0];
        (q.keeperFeeBps, q.maxSlippage, q.lower, q.upper, q.condition) =
            (s.keeperFeeBps, s.maxSlippage, s.lower, s.upper, s.condition);

        _approve(p.key.currency0, p.amount0Max);
        _approve(p.key.currency1, p.amount1Max);
        id = orders.createOrder{value: msg.value}(q);
        _approve(p.key.currency0, 0);
        _approve(p.key.currency1, 0);

        orderId = id;
        poolIndex = orders.getOrder(id).poolIndex;
        _checkBook(poolIndex); // the first strategy was checked by createOrder itself
        (currency0, currency1) = (p.key.currency0, p.key.currency1);
        expiry = p.expiry;
        lastSwitch = uint32(block.timestamp);
        _refund(p.key.currency0);
        _refund(p.key.currency1);
        emit Opened(id, p.expiry);
    }

    // ---------------------------------------------------------------- the agent

    /// @notice Switch the position to approved strategy `to`. The agent only; within the cooldown and the daily limit,
    /// and never while the live strategy is acting (a side true now, or its hold counting).
    function switchTo(uint8 to) external {
        if (msg.sender != agent || agent == address(0)) revert NotAgent();
        if (block.timestamp < uint256(lastSwitch) + cooldown) revert CoolingDown(uint256(lastSwitch) + cooldown);
        uint32 today = uint32(block.timestamp / 1 days);
        if (today != day) (day, switchesToday) = (today, 0);
        if (switchesToday >= maxSwitchesPerDay) revert DailyLimit();
        _notActing();
        switchesToday++;
        _switch(to);
    }

    // ---------------------------------------------------------------- the owner

    /// @notice Switch to an approved strategy with no cooldown or daily limit.
    function ownerSwitch(uint8 to) external onlyOwner {
        _switch(to);
    }

    /// @notice Set any rule on the position, approved or not, and its expiry: the owner's own decision. It also takes
    /// the agent off, so the agent cannot replace that rule with a book strategy; setAgent hands it back.
    function ownerSetRule(ConditionalOrders.UpdateParams calldata u) external onlyOwner {
        if (orderId == 0) revert NotOpen();
        orders.updateOrder(orderId, u);
        expiry = u.expiry;
        current = OWN_RULE;
        lastSwitch = uint32(block.timestamp);
        if (agent != address(0)) {
            agent = address(0);
            emit AgentSet(address(0));
        }
        emit RuleSetByOwner(u.expiry);
    }

    /// @notice Replace the agent, or remove it with address(0). Takes effect at once.
    function setAgent(address agent_) external onlyOwner {
        agent = agent_;
        emit AgentSet(agent_);
    }

    /// @notice Close the position: its tokens come to this vault, then go to `to` with everything else it holds.
    function cancel(address to) external onlyOwner {
        if (orderId == 0) revert NotOpen();
        // a step may have closed it already (everything withdrawn): then only the payouts are left to send
        if (orders.getOrder(orderId).owner != address(0)) orders.cancel(orderId);
        emit Cancelled(orderId);
        _sweep(currency0, to);
        _sweep(currency1, to);
    }

    /// @notice Send this vault's whole balance of `currency` (a step's payout, say) to `to`.
    function sweep(Currency currency, address to) external onlyOwner returns (uint256 amount) {
        amount = _sweep(currency, to);
    }

    /// @notice Payouts the order could not deliver here are kept for this vault in ConditionalOrders: send them on.
    function withdrawOwed(Currency currency, address to) external onlyOwner returns (uint256) {
        return orders.withdraw(currency, to);
    }

    // ---------------------------------------------------------------- views

    function book() external view returns (Strategy[] memory) {
        return _book;
    }

    function bookLength() external view returns (uint256) {
        return _book.length;
    }

    /// @notice When the agent may switch next, and how many switches it has left today.
    function agentAllowance() external view returns (uint256 nextSwitchAt, uint8 leftToday) {
        nextSwitchAt = uint256(lastSwitch) + cooldown;
        uint32 today = uint32(block.timestamp / 1 days);
        leftToday = today == day ? maxSwitchesPerDay - switchesToday : maxSwitchesPerDay;
    }

    // ---------------------------------------------------------------- internal

    function _switch(uint8 to) internal {
        if (orderId == 0) revert NotOpen();
        if (to >= _book.length) revert UnknownStrategy();
        if (to == current) revert SameStrategy();
        Strategy memory s = _book[to];
        emit Switched(current, to, msg.sender);
        (current, lastSwitch) = (to, uint32(block.timestamp)); // state first, then the call
        orders.updateOrder(
            orderId,
            ConditionalOrders.UpdateParams({
                expiry: expiry,
                keeperFeeBps: s.keeperFeeBps,
                maxSlippage: s.maxSlippage,
                lower: s.lower,
                upper: s.upper,
                condition: s.condition
            })
        );
    }

    /// @dev Reverts while a side of the live rule is true or its hold is counting: then it is about to run.
    function _notActing() internal view {
        ConditionalOrders.Order memory o = orders.getOrder(orderId);
        if (o.owner == address(0)) return; // closed (or not open): _switch reverts
        for (uint256 i; i < 2; ++i) {
            bool upper = i == 1;
            if (orders.armedAt(orderId, upper) != 0) revert StrategyActing(upper);
            if (rules.met(address(orders), orderId, o.poolIndex, o.lowerState, o.upperState, upper)) {
                revert StrategyActing(upper);
            }
        }
    }

    /// @dev Every strategy must be one ConditionalOrders.updateOrder accepts for this one-leg order, so the agent never
    /// reaches for one that cannot be switched to. (A trailing side also needs the pool near Chainlink when switched
    /// to: that depends on the moment, not the strategy.)
    function _checkBook(uint24 pool) internal view {
        for (uint256 i = 1; i < _book.length; ++i) {
            Strategy memory s = _book[i];
            OrderState.Side memory lo = OrderState.decodeSide(s.lower);
            OrderState.Side memory up = OrderState.decodeSide(s.upper);
            if (lo.checker == OrderState.CHECK_OFF && up.checker == OrderState.CHECK_OFF) revert BadStrategy(i);
            if (s.keeperFeeBps > orders.MAX_KEEPER_FEE_BPS()) revert BadStrategy(i);
            if (s.condition != address(0) && s.condition.code.length == 0) revert BadStrategy(i);
            try rules.checkSide(s.lower, false, pool, OrderState.LEG_RANGE, false) {}
            catch {
                revert BadStrategy(i);
            }
            try rules.checkSide(s.upper, true, pool, OrderState.LEG_RANGE, false) {}
            catch {
                revert BadStrategy(i);
            }
        }
    }

    function _approve(Currency c, uint256 amount) internal {
        if (!c.isAddressZero()) ERC20(Currency.unwrap(c)).safeApprove(address(orders), amount);
    }

    function _refund(Currency c) internal {
        _sweep(c, owner);
    }

    function _sweep(Currency c, address to) internal returns (uint256 amount) {
        amount = c.balanceOfSelf();
        if (amount == 0) return 0;
        if (c.isAddressZero()) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert EthTransferFailed();
        } else {
            ERC20(Currency.unwrap(c)).safeTransfer(to, amount);
        }
        emit Swept(c, to, amount);
    }
}

/// @title PlaybookFactory
/// @notice Makes a PlaybookVault for the sender (a minimal clone of `implementation`) and opens its position in one call. Approve this factory for the two
/// tokens first (the amounts in the order's amount0Max / amount1Max are moved to the new vault; what the order does
/// not take is returned to the sender in the same call).
contract PlaybookFactory {
    using SafeTransferLib for ERC20;

    ConditionalOrders public immutable orders;
    PlaybookVault public immutable implementation;
    mapping(address owner => address[]) internal _vaultsOf;

    event VaultCreated(address indexed owner, address indexed vault, address indexed agent, uint256 orderId);

    error WrongImplementation();

    /// @param implementation_ A PlaybookVault deployed for `orders_` (deployed apart: the vault's code is too large to
    /// deploy inside this factory's own deployment on chains with costly code, such as Ethereum Sepolia).
    constructor(ConditionalOrders orders_, PlaybookVault implementation_) {
        if (implementation_.orders() != orders_ || implementation_.owner() != address(implementation_)) {
            revert WrongImplementation();
        }
        orders = orders_;
        implementation = implementation_;
    }

    function create(
        address agent,
        uint32 cooldown,
        uint8 maxSwitchesPerDay,
        PlaybookVault.Strategy[] calldata book,
        ConditionalOrders.CreateParams calldata p
    ) external payable returns (PlaybookVault vault, uint256 orderId) {
        vault = PlaybookVault(payable(Clones.clone(address(implementation))));
        vault.initialize(msg.sender, agent, cooldown, maxSwitchesPerDay, book);
        if (!p.key.currency0.isAddressZero()) {
            ERC20(Currency.unwrap(p.key.currency0)).safeTransferFrom(msg.sender, address(vault), p.amount0Max);
        }
        ERC20(Currency.unwrap(p.key.currency1)).safeTransferFrom(msg.sender, address(vault), p.amount1Max);
        orderId = vault.open{value: msg.value}(p);
        _vaultsOf[msg.sender].push(address(vault));
        emit VaultCreated(msg.sender, address(vault), agent, orderId);
    }

    function vaultsOf(address owner) external view returns (address[] memory) {
        return _vaultsOf[owner];
    }
}
