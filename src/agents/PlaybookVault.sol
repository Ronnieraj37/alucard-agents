// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Built during ETHGlobal Agentic Markets (not part of the contracts reviewed for the UHI11 hookathon).

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ERC20} from "solmate/src/tokens/ERC20.sol";
import {SafeTransferLib} from "solmate/src/utils/SafeTransferLib.sol";
import {ConditionalOrders} from "../ConditionalOrders.sol";
import {OrderState} from "../libraries/OrderState.sol";

/// @title PlaybookVault
/// @notice A liquidity provider's playbook: a few exact strategies the owner approved for one Uniswap v4 position, and an
/// agent allowed to switch the position between them. The agent can never write or change a strategy, move or take
/// tokens, change the expiry or the keeper fee beyond what an approved strategy says, or switch faster than the
/// cooldown or more often than the daily limit. The owner can do everything the agent can without those limits, replace
/// or remove the agent, cancel the position, and take every token out, at any time.
/// @dev One vault per playbook (made by PlaybookFactory), so every token it holds is its owner's. The vault owns one
/// ConditionalOrders order; a switch is ConditionalOrders.updateOrder, which changes the live rule and leaves the
/// position and its tokens where they are. One-leg orders only: an approved strategy cannot move the money to another
/// pool. A switch restarts the new rule's holds and trails (updateOrder does), so the cooldown must be at least the
/// longest hold in the book: an agent switching back and forth can then delay a confirmed condition by one cooldown,
/// never keep it from running.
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

    ConditionalOrders public immutable orders;
    address public immutable factory;
    address public immutable owner;
    uint32 public immutable cooldown;
    uint8 public immutable maxSwitchesPerDay;

    address public agent;
    uint256 public orderId; // 0 until opened
    Currency public currency0; // the position's tokens (one-leg orders stay in their pool)
    Currency public currency1;
    uint32 public expiry;
    uint8 public current; // the approved strategy live now (index into the book)
    uint32 public lastSwitch;
    uint32 public day; // the UTC day switchesToday counts
    uint8 public switchesToday;
    Strategy[] internal _book;

    error NotOwner();
    error NotAgent();
    error NotFactory();
    error AlreadyOpen();
    error NotOpen();
    error BadBook();
    error BadLimits();
    error CooldownShorterThanHold(uint256 strategy, uint256 holdSeconds);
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

    constructor(
        ConditionalOrders orders_,
        address owner_,
        address agent_,
        uint32 cooldown_,
        uint8 maxSwitchesPerDay_,
        Strategy[] memory book_
    ) {
        if (book_.length < 2 || book_.length > MAX_STRATEGIES) revert BadBook();
        if (cooldown_ < MIN_COOLDOWN || maxSwitchesPerDay_ == 0 || maxSwitchesPerDay_ > MAX_SWITCHES_PER_DAY) {
            revert BadLimits();
        }
        for (uint256 i; i < book_.length; ++i) {
            uint256 hold = _holdSeconds(book_[i]);
            if (hold > cooldown_) revert CooldownShorterThanHold(i, hold);
            _book.push(book_[i]);
        }
        orders = orders_;
        factory = msg.sender;
        owner = owner_;
        agent = agent_;
        cooldown = cooldown_;
        maxSwitchesPerDay = maxSwitchesPerDay_;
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
        (currency0, currency1) = (p.key.currency0, p.key.currency1);
        expiry = p.expiry;
        lastSwitch = uint32(block.timestamp);
        _refund(p.key.currency0);
        _refund(p.key.currency1);
        emit Opened(id, p.expiry);
    }

    // ---------------------------------------------------------------- the agent

    /// @notice Switch the position to approved strategy `to`. The agent only; within the cooldown and the daily limit.
    function switchTo(uint8 to) external {
        if (msg.sender != agent || agent == address(0)) revert NotAgent();
        if (block.timestamp < uint256(lastSwitch) + cooldown) revert CoolingDown(uint256(lastSwitch) + cooldown);
        uint32 today = uint32(block.timestamp / 1 days);
        if (today != day) (day, switchesToday) = (today, 0);
        if (switchesToday >= maxSwitchesPerDay) revert DailyLimit();
        switchesToday++;
        _switch(to);
    }

    // ---------------------------------------------------------------- the owner

    /// @notice Switch to an approved strategy with no cooldown or daily limit.
    function ownerSwitch(uint8 to) external onlyOwner {
        _switch(to);
    }

    /// @notice Set any rule on the position, approved or not, and its expiry: the owner's own decision.
    function ownerSetRule(ConditionalOrders.UpdateParams calldata u) external onlyOwner {
        if (orderId == 0) revert NotOpen();
        orders.updateOrder(orderId, u);
        expiry = u.expiry;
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
        emit Switched(current, to, msg.sender);
        current = to;
        lastSwitch = uint32(block.timestamp);
    }

    /// @dev The longest hold either side of a strategy asks for, in seconds.
    function _holdSeconds(Strategy memory s) internal pure returns (uint256) {
        uint256 a = OrderState.decodeSide(s.lower).holdMinutes;
        uint256 b = OrderState.decodeSide(s.upper).holdMinutes;
        return (a > b ? a : b) * 60;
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
/// @notice Makes a PlaybookVault for the sender and opens its position in one call. Approve this factory for the two
/// tokens first (the amounts in the order's amount0Max / amount1Max are moved to the new vault; what the order does
/// not take is returned to the sender in the same call).
contract PlaybookFactory {
    using SafeTransferLib for ERC20;

    ConditionalOrders public immutable orders;
    mapping(address owner => address[]) internal _vaultsOf;

    event VaultCreated(address indexed owner, address indexed vault, address indexed agent, uint256 orderId);

    constructor(ConditionalOrders orders_) {
        orders = orders_;
    }

    function create(
        address agent,
        uint32 cooldown,
        uint8 maxSwitchesPerDay,
        PlaybookVault.Strategy[] calldata book,
        ConditionalOrders.CreateParams calldata p
    ) external payable returns (PlaybookVault vault, uint256 orderId) {
        vault = new PlaybookVault(orders, msg.sender, agent, cooldown, maxSwitchesPerDay, book);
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
