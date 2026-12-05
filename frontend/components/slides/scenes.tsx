"use client";

import { type CSSProperties, type ReactNode } from "react";
import { HookFilm } from "./HookFilm";
import { useCount } from "./useTimeline";

/* ------------------------------------------------------------------ helpers */

const TESTS = 277; // forge test, at submission

const d = (ms: number): CSSProperties => ({ ["--d" as string]: `${ms}ms` });

function Head({ eyebrow, title, width = 1700 }: { eyebrow: string; title: ReactNode; width?: number }) {
  return (
    <>
      <p className="s-eyebrow in">{eyebrow}</p>
      <h2 className="s-title in" style={{ ...d(90), maxWidth: width }}>
        {title}
      </h2>
    </>
  );
}

function Count({ to, dp = 0, prefix = "", suffix = "", delay = 0, duration = 1400 }: { to: number; dp?: number; prefix?: string; suffix?: string; delay?: number; duration?: number }) {
  const v = useCount(to, delay, duration);
  return (
    <>
      {prefix}
      {v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}
      {suffix}
    </>
  );
}

/** A planet with rings turning around it: the cover and the close. */
function Orbit({ size = 680 }: { size?: number }) {
  return (
    <div className="ob" style={{ width: size, height: size }} aria-hidden="true">
      <div className="ob-glow" />
      {[0, 1, 2].map((k) => (
        <div key={k} className={`ob-ring r${k}`}>
          <i />
        </div>
      ))}
      <div className="ob-planet" />
    </div>
  );
}


/* ------------------------------------------------------------------ story: the night it falls */

const FALL = "M0,120 C120,110 200,140 300,128 S460,96 560,118 S700,150 760,170 S860,330 920,420 S1040,520 1120,540";

function Night({ step }: { step: number }) {
  return (
    <div className="nt">
      <p className="nt-clock in" style={d(100)}>3:12 AM</p>
      <svg className="nt-chart" viewBox="0 0 1120 600" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="ntFill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#ff5d7a" stopOpacity="0.35" />
            <stop offset="1" stopColor="#ff5d7a" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path className="nt-area" d={`${FALL} L1120,600 L0,600 Z`} fill="url(#ntFill)" />
        <path className="nt-line" d={FALL} />
        <circle className="nt-dot" cx="1120" cy="540" r="10" />
      </svg>
      <div className="nt-text">
        <p className="nt-drop in" style={d(1400)}>
          ETH <b>−9%</b>
        </p>
        {step >= 1 && (
          <p className="nt-line2 in">
            Your liquidity is still in the pool. <em>You are asleep.</em>
          </p>
        )}
        {step >= 2 && (
          <p className="nt-q in">
            Who moves it?
          </p>
        )}
      </div>
      <p className="nt-note s-small">A scenario, not a forecast</p>
    </div>
  );
}

/* ------------------------------------------------------------------ story: while you sleep */

function Drop({ step }: { step: number }) {
  return (
    <>
      <Head eyebrow="While you sleep" title={<>The same night, <em>two LPs.</em></>} />
      <div className="dr">
        <div className={`dr-side bad ${step >= 1 ? "on" : ""}`}>
          <p className="dr-k">Without a strategy</p>
          <ul>
            <li>Price leaves the range: <b>no fees</b></li>
            <li>The pool sells you into the falling token</li>
            <li>Nothing happens until you wake up</li>
          </ul>
          <p className="dr-end">● Out of range, 100% in the token that fell</p>
        </div>
        <div className={`dr-side good ${step >= 2 ? "on" : ""}`}>
          <p className="dr-k">With Alucard</p>
          <ul>
            <li>The next ordinary swap crosses your level</li>
            <li>Uniswap calls our hook, Chainlink confirms the price</li>
            <li>Your group exits in that same swap, into USDC</li>
          </ul>
          <p className="dr-end">✓ Exited by your rule. No bot. Nobody awake.</p>
        </div>
      </div>
      {step >= 2 && (
        <p className="s-lead in" style={{ ...d(300), marginTop: 40 }}>
          The rule you set (or your agent proposed and you signed) <b>is the contract.</b> Here is how it runs →
        </p>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ 1 · cover */

function Cover() {
  return (
    <div className="cv">
      <div className="cv-text">
        <p className="s-eyebrow in">ETHGlobal Agentic Markets · Continuity track</p>
        <h1 className="cv-title in" style={d(120)}>
          Alu<em>card</em>
        </h1>
        <p className="s-lead in" style={{ ...d(260), maxWidth: 800 }}>
          Your Uniswap position, with your own rules. Now an AI agent can research and run it for you, without ever holding your money.
        </p>
        <div className="cv-tags in" style={d(420)}>
          {["Uniswap v4 hook", "Agents propose · you sign · contracts enforce", "Live on Sepolia and Unichain"].map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>
      <div className="in-scale" style={d(150)}>
        <Orbit />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 2 · the problem, and why */

function Problem({ step }: { step: number }) {
  const facts = [
    ["$0", "in fees, out of range"],
    ["100%", "in the token that fell"],
    ["24/7", "someone has to watch"],
  ];
  return (
    <>
      <Head eyebrow="The problem" title={<>A third of the liquidity is <em>asleep.</em></>} />
      <div className="pb">
        <div className="pb-left">
          <p className="num pb-big in" style={d(250)}>
            <Count to={29.4} dp={1} suffix="%" delay={250} />
          </p>
          <p className="s-lead in" style={d(400)}>
            of concentrated liquidity sat out of range, earning nothing
          </p>
          <div className="pb-facts">
            {facts.map(([n, t], k) => (
              <div key={n} className="in" style={d(650 + k * 140)}>
                <p className="num">{n}</p>
                <p>{t}</p>
              </div>
            ))}
          </div>
          <p className="s-small in" style={d(1100)}>
            Dune, Jan–Jun 2026, via The Block
          </p>
        </div>
        {step >= 1 && (
          <div className="pb-why in">
            <p className="pb-why-h">Why? On Uniswap, a position has two buttons.</p>
            <div className="uni">
              <div className="uni-top">
                <span>ETH / USDC · 0.3%</span>
                <span className="uni-out">● Out of range</span>
              </div>
              <div className="uni-btns">
                <span>Add liquidity</span>
                <span>Remove liquidity</span>
              </div>
              <div className="uni-none in" style={d(500)}>
                <span>When the price leaves my range…</span>
                <b>no such setting</b>
              </div>
            </div>
            <p className="pb-why-s in" style={d(700)}>
              Nothing to set, nothing to trigger. If you are not watching, nothing happens.
            </p>
          </div>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 3 · the idea */

const IDEA = [
  { tag: "Move and return", when: "the price falls out of my range", then: "Park it in a stablecoin pool. Bring it back when the price recovers." },
  { tag: "Leave when fees dry up", when: "fees earn less than 10% a year", then: "Take my liquidity out." },
  { tag: "Your own condition", when: "my contract says yes", then: "Anything you can write: a depeg, volatility." },
];

function Idea() {
  return (
    <>
      <Head eyebrow="Alucard" title={<>If this happens, <em>do that.</em></>} />
      <div className="us-grid">
        {IDEA.map((u, k) => (
          <div key={u.tag} className="us-card in" style={d(260 + k * 140)}>
            <p className="us-tag">{u.tag}</p>
            <p className="us-when">
              <span>If</span> {u.when},
            </p>
            <p className="us-then">{u.then}</p>
          </div>
        ))}
      </div>
      <p className="s-lead in" style={{ ...d(900), marginTop: 56 }}>
        Re-range, take profit, trailing stops, compound: any mix, on both sides.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ 4 · how it compares */

// from each project's public docs (README, "How it compares")
const VS: [string, string, string, string, string][] = [
  ["Exit, re-range, compound", "Yes", "Exit only", "Managed for you", "Yes"],
  ["Move to another pool, come back by your rule", "—", "—", "—", "Yes"],
  ["Your own condition, as a contract", "—", "—", "—", "Yes"],
  ["Replay the whole strategy first", "—", "—", "—", "Yes"],
  ["Exits inside the swap itself", "Revert’s v4 hook", "—", "—", "Yes, by group"],
  ["Audited, on mainnet", "Yes", "Yes", "Yes", "Not yet"],
];

function Why() {
  return (
    <>
      <Head eyebrow="How it compares" title={<>Presets exist. <em>Your rules don’t.</em></>} />
      <div className="vs">
        <div className="vs-r h in" style={d(200)}>
          <span />
          <span>Revert, Krystal</span>
          <span>KyberSwap</span>
          <span>LP vaults</span>
          <span>Alucard</span>
        </div>
        {VS.map((r, k) => (
          <div key={r[0]} className={`vs-r in ${r[4] === "Not yet" ? "no" : ""}`} style={d(300 + k * 110)}>
            {r.map((c, i) => (
              <span key={i}>{c}</span>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 5 · when: from one price to anything */

const WHEN: { t: string; s: string; at: number }[] = [
  { t: "This pool’s price", s: "drops below a price you set", at: 0 },
  { t: "Leaves my range", s: "or moves 2% past it", at: 0 },
  { t: "Another pool’s price", s: "any pool, any pair of listed tokens", at: 1 },
  { t: "Chainlink’s price", s: "the market price of the pair", at: 1 },
  { t: "A turn from the high", s: "falls 8% from its best", at: 2 },
  { t: "A timer", s: "every 24 hours", at: 2 },
  { t: "Fees earned", s: "0.5% of the position", at: 2 },
  { t: "Fee rate", s: "earns less than 10% a year", at: 2 },
  { t: "Your own contract", s: "anything that says yes", at: 3 },
];

function When({ step }: { step: number }) {
  const lines = ["Start with this pool’s price.", "Then point it at another pool.", "Then time, fees, a turn.", "Or anything at all."];
  return (
    <>
      <Head eyebrow="When" title={<>{lines[Math.min(step, 3)].split(" ").slice(0, -1).join(" ")} <em>{lines[Math.min(step, 3)].split(" ").slice(-1)}</em></>} />
      <div className="wh">
        {WHEN.map((w) => (
          <div key={w.t} className={`wh-tile ${w.at <= step ? "on" : ""} ${w.at === step ? "new" : ""} ${w.at === 3 ? "own" : ""}`}>
            <b>{w.t}</b>
            <span>{w.s}</span>
          </div>
        ))}
      </div>
      <p className="s-small in" style={{ ...d(600), marginTop: 36 }}>
        Two conditions per side, with and / or.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ 6 · your own condition */

function Cards() {
  return (
    <>
      <Head eyebrow="Your own condition" title={<>Anything that answers <em>yes or no.</em></>} />
      <pre className="cd-code in" style={d(250)}>
        <span className="k">interface</span> IAlucardCondition {"{\n"}
        {"  "}
        <span className="k">function</span> <span className="f">isMet</span>(address vault, uint256 orderId, bool upper){"\n"}
        {"    "}external view returns (<span className="k">bool</span>);{"\n"}
        {"}"}
      </pre>
      <div className="cd-uses">
        {["A stablecoin depeg", "Volatility", "A DAO vote", "Gas price", "Any on-chain signal"].map((u, k) => (
          <span key={u} className="in" style={d(500 + k * 90)}>
            {u}
          </span>
        ))}
      </div>
      <p className="s-lead in" style={{ ...d(1000), marginTop: 44 }}>
        Paste its address. It only decides <b>when</b>; it can’t touch your money.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ 8 · build a strategy */

type StLine = { side: "down" | "up"; k: string; title: string; sub: string };

const ST_LINES: StLine[] = [
  { side: "down", k: "When", title: "Leaves my range", sub: "WETH leaves the range below" },
  { side: "down", k: "Then", title: "Into USDT / USDC", sub: "Swap to USDC, then a ±0.2% range" },
  { side: "down", k: "Return", title: "When WETH is back", sub: "Into the same range" },
  { side: "up", k: "When", title: "Reaches a price", sub: "WETH rises above 1,790 USDC" },
  { side: "up", k: "Then", title: "Withdraw 25%", sub: "To your wallet" },
  { side: "up", k: "Again", title: "At most four times", sub: "The price steps 5% further each time" },
];

function Side({ name, tone, lines }: { name: string; tone: "down" | "up"; lines: StLine[] }) {
  return (
    <div className="st-col">
      <p className={`st-side ${tone}`}>{name}</p>
      {lines.map((l) => (
        <div key={l.title} className="st-line">
          <span className="st-k">{l.k}</span>
          <span>
            <h3>{l.title}</h3>
            <p>{l.sub}</p>
          </span>
        </div>
      ))}
    </div>
  );
}

function Build({ step }: { step: number }) {
  const down = step >= 1 ? ST_LINES.filter((l) => l.side === "down") : [];
  const up = step >= 2 ? ST_LINES.filter((l) => l.side === "up") : [];
  return (
    <>
      <Head eyebrow="Build it" title={<>Two sides. <em>Pick what happens.</em></>} />
      <div className="st">
        <Side name="If WETH falls" tone="down" lines={down} />
        <Side name="If WETH rises" tone="up" lines={up} />
        <p className="st-words in" key={step}>
          {step === 0 && "Cards, or one sentence to the assistant. The builder only offers what fits."}
          {step === 1 && "Falls out of range: move into USDT/USDC, come back when WETH is back."}
          {step >= 2 && "Rises: take 25% profit, up to four times. That is the whole strategy."}
        </p>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 9 · your position, at a glance */

const PS_STEPS = [
  { badge: "● In range", tone: "ok", line: "In range, earning fees. Watching: WETH leaves my range below.", price: 1712, down: "Watching", back: "—" },
  { badge: "● Out of range", tone: "warn", line: "Out of range: not earning fees. Watching: WETH leaves my range below.", price: 1671, down: "Ready: a keeper runs it now", back: "—" },
  { badge: "● Moved to USDT/USDC", tone: "blue", line: "Moved to USDT/USDC, earning fees there. Watching: WETH is back in my range.", price: 1642, down: "Ran 2 min ago: moved into USDT/USDC", back: "Waiting: WETH 1,642, back above 1,703" },
  { badge: "● In range", tone: "ok", line: "In range, earning fees. Watching: WETH leaves my range below.", price: 1712, down: "Watching (ready for next time)", back: "Ran 1 min ago: back into the same range" },
];

function Position({ step }: { step: number }) {
  const st = PS_STEPS[Math.min(step, PS_STEPS.length - 1)];
  const lo = 1686;
  const hi = 1727;
  const x = (v: number) => ((v - 1620) / (1760 - 1620)) * 100;
  return (
    <>
      <Head eyebrow="Your position" title={<>Always know <em>what happens next.</em></>} />
      <div className="ps">
        <div className="ps-card in" style={d(200)}>
          <div className="ps-top">
            <span className="ps-pair">WETH / USDC · 0.3%</span>
            <span className={`ps-badge ${st.tone}`}>{st.badge}</span>
          </div>
          <p className="ps-line">{st.line}</p>
          <div className="ps-bar">
            <i className="ps-range" style={{ left: `${x(lo)}%`, width: `${x(hi) - x(lo)}%` }} />
            <b className="ps-dot" style={{ left: `${x(st.price)}%` }}>
              <em>{st.price.toLocaleString("en-US")}</em>
            </b>
          </div>
          <div className="ps-rows">
            <div>
              <span>If WETH falls · move into USDT/USDC</span>
              <b className={step === 1 ? "go" : ""}>{st.down}</b>
            </div>
            <div>
              <span>Way back · when WETH is back in my range</span>
              <b>{st.back}</b>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 10 · the backtest */

function Backtest({ step }: { step: number }) {
  const flow = [
    ["Every real swap", "Ethereum mainnet ETH/USDC, swap by swap"],
    ["Your rules, as the contract runs them", "Same steps, same order: money within 0.1%"],
    ["What it costs", "Fees earned and paid, keeper fees, slippage"],
  ];
  return (
    <>
      <Head eyebrow="The backtest" title={step === 0 ? <>Is your strategy <em>any good?</em></> : <>Replay it on <em>real history.</em></>} />
      {step === 0 && (
        <p className="s-lead in" style={{ ...d(300), marginTop: 40, maxWidth: 1100 }}>
          You built a strategy. Before any money moves, you should know how it would have done.
        </p>
      )}
      {step === 1 && (
        <div className="bt-flow">
          {flow.map(([h, t], k) => (
            <div key={h} className="bt-step in" style={d(150 + k * 220)}>
              <span className="bt-n">{k + 1}</span>
              <b>{h}</b>
              <span>{t}</span>
            </div>
          ))}
        </div>
      )}
      {step >= 2 && (
        <div className="bt-res in" style={d(100)}>
          <div className="bt-nums">
            <div>
              <p className="num">9 of 22</p>
              <span>monthly windows where a step ran</span>
            </div>
            <div>
              <p className="num glow">7 of 9</p>
              <span>of those beat the same position without it: the May–June fall</span>
            </div>
            <div>
              <p className="num">2 of 9</p>
              <span>lost, in choppy June</span>
            </div>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/shots/backtest-windows.jpg" alt="The app's backtest over every 30-day window: a step ran in 9 of 22; when it ran it beat no strategy 7 of 9" />
          <p>
            “Move to USDT/USDC while out of range”, $10,000 on mainnet ETH/USDC 0.30%, 5 Apr – 3 Oct 2026. Over all 180 days, which ended in a recovery, it
            trailed: $10,241 vs $10,604 without it, $11,481 holding. It does what you tell it; the replay shows when that helps.
          </p>
        </div>
      )}
    </>
  );
}


/* ------------------------------------------------------------------ agentic markets: where it comes from */

const UHI = ["A v4 hook that runs exits inside swaps", "Your own strategy: conditions, steps, moves to another pool and back", "Chainlink-checked: no step sells into a pushed price", "Any keeper runs the longer strategies, for the fee you set", "A backtest on every real mainnet swap"];
const NOW = ["An MCP server and a skill: any agent can use Alucard", "Research runs: pick on old history, score on unseen history", "Playbooks: an agent switches between strategies you approved", "Bring a Uniswap v3 or v4 position you already hold", "One link: open the suggestion in the app, then sign"];

function Origin() {
  return (
    <>
      <Head eyebrow="Continuity" title={<>Built at UHI11. <em>Extended for agents.</em></>} />
      <div className="og">
        <div className="og-col in" style={d(250)}>
          <p className="og-when">Uniswap Hook Incubator 11 · from 19 Nov 2026</p>
          <h3>Alucard, for people</h3>
          <ul>
            {UHI.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p className="og-foot">Live on Sepolia and Unichain Sepolia · 244 contract tests</p>
        </div>
        <div className="og-arrow in" style={d(500)}>→</div>
        <div className="og-col now in" style={d(650)}>
          <p className="og-when">ETHGlobal Agentic Markets · 3–6 Dec 2026</p>
          <h3>Alucard, for agents</h3>
          <ul>
            {NOW.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p className="og-foot">The hookathon code is unchanged; everything new is on top of it</p>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ agentic markets: the question */

const TRUST = [
  { tag: "Give it your key", when: "One injected prompt", then: "and the agent signs away your position. Nothing stops it." },
  { tag: "Give it a vault", when: "Someone else’s contract", then: "holds your money, and runs their strategy, not yours." },
  { tag: "Alucard", when: "The agent proposes", then: "You read it, replay it and sign it. The contracts enforce every limit." },
];

function AgentQuestion() {
  return (
    <>
      <Head eyebrow="The agent question" title={<>Should an agent <em>hold your liquidity?</em></>} />
      <div className="us-grid">
        {TRUST.map((u, k) => (
          <div key={u.tag} className={`us-card in ${k === 2 ? "us-ours" : ""}`} style={d(260 + k * 160)}>
            <p className="us-tag">{u.tag}</p>
            <p className="us-when">{u.when}</p>
            <p className="us-then">{u.then}</p>
          </div>
        ))}
      </div>
      <p className="s-lead in" style={{ ...d(900), marginTop: 56 }}>
        Agents do the work: research, propose, watch, switch. They never hold the money.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ agentic markets: from a chat to a signed position */

const FLOW = [
  ["Research", "check_strategy, replay_strategy over many windows, run_research: chosen on Apr–Jul, scored on Aug–Oct, in a signed report"],
  ["One link", "The suggestion only: pool, strategy, range, amount. No wallet, no calldata, a checksum"],
  ["The app", "The strategy in words, its replay on real swaps, the deposit, what an exit costs. Change the amount"],
  ["You sign", "Connect your wallet; the app builds the calls for it and decodes each one before you sign"],
];

function Flow({ step }: { step: number }) {
  return (
    <>
      <Head eyebrow="Before bed · ask your agent" title={<>From a chat <em>to a signed position.</em></>} />
      <div className="ag">
        <div className="ag-chat in" style={d(200)}>
          <p className="ag-me">Protect my ETH/USDC position if ETH drops. 500 USDC.</p>
          <p className="ag-ai">
            I replayed three strategies on real swaps. Chosen on April–July and scored on August–October, the stop that converts to USDC held up best; it would have
            lost to holding in a rally. Your call:
            <span className="ag-link">Open this strategy in Alucard and sign · alucard-agents.vercel.app</span>
          </p>
          <p className="ag-note">Illustrative chat. The link is exactly what the tools return.</p>
        </div>
        <div className="ag-steps">
          {FLOW.map(([h, t], k) => (
            <div key={h} className={`ag-step ${k <= step ? "on" : ""}`}>
              <span className="bt-n">{k + 1}</span>
              <span>
                <b>{h}</b>
                <em>{t}</em>
              </span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ agentic markets: playbooks */

function Playbook() {
  const rows: [string, string][] = [
    ["Switch between 2 to 8 strategies you approved", "Write a strategy, or change one"],
    ["After a cooldown you set (10 minutes or more)", "Move, send or withdraw a token"],
    ["At most as many times a day as you allow", "Switch while the live strategy is acting"],
    ["Read why it may not switch now", "Act at all once you remove it"],
  ];
  return (
    <>
      <Head eyebrow="Playbooks" title={<>Let an agent run it, <em>inside a book you wrote.</em></>} />
      <div className="ls">
        <div className="ls-h in" style={d(200)}>
          <span>The agent can</span>
          <span>The agent can never</span>
        </div>
        {rows.map(([a, b], k) => (
          <div key={a} className="ls-row in" style={d(320 + k * 120)}>
            <span className="ls-us">{a}</span>
            <span className="ls-them">{b}</span>
          </div>
        ))}
      </div>
      <p className="s-lead in" style={{ ...d(900), marginTop: 44 }}>
        The position sits in <b>your own vault</b>. You switch at once, remove the agent, or close and take everything out, any time.
      </p>
      <p className="s-small in" style={{ ...d(1050), marginTop: 18 }}>
        PlaybookVault: a 45-byte clone per owner. Tested end to end on both testnets: a fresh agent key waited out the cooldown and switched; the owner took over and closed.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ agentic markets: alerts */

function AlertsSlide({ step }: { step: number }) {
  return (
    <>
      <Head eyebrow="Morning · alerts recorded on Hedera" title={<>Something happens. <em>Your agent tells you.</em></>} />
      <div className="hx">
        <div className={`hx-col ${step >= 0 ? "on" : ""}`}>
          <p className="hx-k">Ethereum Sepolia</p>
          <div className="hx-card">
            <b>Shared position #6 exited</b>
            <span>The hook withdrew it inside a swap. Its tokens wait for the owner.</span>
          </div>
          <p className="hx-sub">The watcher reads Chainlink, ranges, steps and claims. A price drop counts only on Chainlink’s price.</p>
        </div>
        <div className={`hx-wire ${step >= 1 ? "on" : ""}`}><i /></div>
        <div className={`hx-col hx-ledger ${step >= 1 ? "on" : ""}`}>
          <p className="hx-k">Hedera Consensus Service · topic 0.0.11750247</p>
          <div className="hx-msg">
            <div className="hx-seq">#1</div>
            <div>
              <code>{`{"kind":"claim_waiting","position":"6",`}<br />{` "title":"Tokens waiting to be claimed"}`}</code>
              <span>consensus 05 Dec 2026, 19:10:22 UTC</span>
            </div>
          </div>
          <div className="hx-msg ghost">
            <div className="hx-seq">#2</div>
            <div>
              <code>next alert…</code>
            </div>
          </div>
          <p className="hx-sub">Ordered and timestamped by consensus. Nobody can edit or delete it, not even us.</p>
        </div>
        <div className={`hx-wire ${step >= 2 ? "on" : ""}`}><i /></div>
        <div className={`hx-col ${step >= 2 ? "on" : ""}`}>
          <p className="hx-k">Your agent</p>
          <div className="hx-chat">
            <p>Heads up: your shared position #6 exited inside a swap, so your strategy did its job. Its tokens are waiting for you to claim.</p>
            <span className="hx-link">Claim them in Alucard · alucard-agents.vercel.app</span>
          </div>
          <p className="hx-sub">Woken by the stream (gRPC from the mirror node), or by get_alerts on a schedule. No key, no server of ours in between.</p>
        </div>
      </div>
      <div className="hx-facts">
        {["No app to install: your agent is the inbox", "Any MCP agent: Claude, ChatGPT, Cursor", "Alerts inform; the contracts already acted"].map((t, k) => (
          <span key={t} className="in" style={d(400 + k * 120)}>
            {t}
          </span>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ agentic markets: safety for agents */

const AGENT_ATTACKS = [
  ["An injected prompt rewrites the plan", "The agent never signs. Every call is decoded on the page; anything that pays someone else, approves a stranger or calls an unknown contract is refused"],
  ["A link changed in passing", "It ends in a checksum: refused, never read as a different strategy. It never carries a wallet"],
  ["A tampered screen, as at Bybit in 2025", "The page explains calls from their own data, not from the agent’s words; your wallet simulates them too"],
  ["A stolen agent key", "It can only switch inside your book, after the cooldown, within the daily limit. You remove it"],
  ["Fitting the past", "Research picks on training history and reports only the held-out score, every candidate listed"],
];

function AgentSafety() {
  return (
    <>
      <Head eyebrow="Safe for agents" title={<>Where agents go wrong, <em>and what stops it.</em></>} />
      <div className="ls">
        <div className="ls-h in" style={d(200)}>
          <span>The attack</span>
          <span>What stops it</span>
        </div>
        {AGENT_ATTACKS.map(([a, b], k) => (
          <div key={a} className="ls-row in" style={d(320 + k * 120)}>
            <span className="ls-them">{a}</span>
            <span className="ls-us">{b}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ agentic markets: why it is good for Uniswap */

const FOR_UNI = [
  { tag: "Liquidity that keeps working", then: "Exits, re-ranges and moves run by rule, not when someone happens to look. Less liquidity asleep out of range." },
  { tag: "Hooks doing real work", then: "Exits run inside ordinary swaps, by group: one withdrawal for 1 or 500 LPs. The swapper gets the gas back." },
  { tag: "Any v4 pool", then: "Listed tokens, with or without our hook: keepers run the strategies the hook doesn’t." },
  { tag: "Positions come in, not out", then: "A Uniswap v3 or v4 position people already hold moves under a strategy, back into v4." },
  { tag: "Every agent speaks Uniswap", then: "One MCP server: Claude, ChatGPT, Cursor can research and manage v4 liquidity, safely." },
  { tag: "Next to Uniswap’s own AI tools", then: "Same plugin layout as uniswap-ai. It picks up where the liquidity planner stops: after the position opens." },
];

function ForUniswap() {
  return (
    <>
      <Head eyebrow="Why this is good for Uniswap" title={<>More liquidity, <em>managed better.</em></>} />
      <div className="fu">
        {FOR_UNI.map((u, k) => (
          <div key={u.tag} className="fu-card in" style={d(250 + k * 110)}>
            <p className="us-tag">{u.tag}</p>
            <p>{u.then}</p>
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 11 · built */

function Proof() {
  const nums: [number, string, string][] = [
    [TESTS, "", "contract tests, attacks included"],
    [12, "", "MCP tools, all read-only: none signs or holds money"],
    [48181, "", "strategy shapes: the builder and the contract agree on every one"],
  ];
  return (
    <>
      <Head eyebrow="Built" title={<>Live on Sepolia <em>and Unichain.</em></>} />
      <p className="s-lead in" style={{ ...d(150), marginTop: 24 }}>
        Agents end to end on both testnets: open, refuse, wait out the cooldown, switch with the agent’s own key, take over, close. Alerts on Hedera testnet, topic 0.0.11750247.
      </p>
      <div className="tri" style={{ marginTop: 80 }}>
        {nums.map(([n, sfx, t], k) => (
          <div key={t} className="in" style={d(300 + k * 160)}>
            <p className={`num tri-n ${k === 0 ? "glow" : ""}`}>
              <Count to={n} dp={n < 1 ? 1 : 0} suffix={sfx} delay={300 + k * 160} />
            </p>
            <p className="s-lead">{t}</p>
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 12 · next */

function Next() {
  const items = ["An audit, then mainnet", "Signed switches: the agent signs why, with its evidence", "Notice with veto: switches wait an hour you can say no in", "A gallery of strategies, ranked by held-out research"];
  return (
    <>
      <Head eyebrow="What’s next" title={<>From testnet <em>to every LP.</em></>} />
      <div className="nx">
        {items.map((t, k) => (
          <p key={t} className="nx-row in" style={d(300 + k * 160)}>
            <span className="num">{String(k + 1).padStart(2, "0")}</span>
            {t}
          </p>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 13 · close */

function Close() {
  return (
    <div className="cv">
      <div className="cv-text">
        <p className="s-eyebrow in">Alucard</p>
        <h1 className="cl-title in" style={d(120)}>
          Set your strategy. <em>Then put it down.</em>
        </h1>
        <div className="cl-links in" style={d(360)}>
          <p className="cl-url">alucard-agents.vercel.app</p>
          <p>MCP server: alucard-agents.vercel.app/api/mcp · Live on Ethereum Sepolia and Unichain Sepolia</p>
          <p>github.com/Ronnieraj37/alucard-agents · first built at UHI11, extended for agents here</p>
        </div>
        <p className="s-lead in" style={d(520)}>
          Thank you.
        </p>
      </div>
      <div className="in-scale" style={d(200)}>
        <Orbit size={560} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ backup: for questions */

const ATTACKS = [
  ["Push the pool to fire your stop", "A pool’s price counts only within ~2% of Chainlink (0.5% for stablecoins)"],
  ["Push it a little, then sell you cheap", "Every swap must fill within your slippage of Chainlink, or the step waits"],
  ["Reset your “only if it lasts”", "Only prices near Chainlink, in every pool the side reads, can restart it"],
  ["Overcharge as the keeper", "The fee is yours to set: at most 1% of what the step moves, whatever the gas"],
  ["Steer the feeds, or pause everyone", "No instant admin power: every change waits two days; no upgrades, no pause"],
  ["Act on an old price, or an L2 outage", "No step runs without a fresh price; cancelling always works"],
];

function Attacks() {
  return (
    <>
      <Head eyebrow="Reviewed, attacked, fixed" title={<>Every attack, <em>and what stops it.</em></>} />
      <div className="ls">
        <div className="ls-h in" style={d(200)}>
          <span>The attack</span>
          <span>What stops it</span>
        </div>
        {ATTACKS.map(([a, b], k) => (
          <div key={a} className="ls-row in" style={d(320 + k * 120)}>
            <span className="ls-them">{a}</span>
            <span className="ls-us">{b}</span>
          </div>
        ))}
      </div>
      <p className="s-small in" style={{ ...d(1200), marginTop: 28 }}>
        Each one is a test the attacker must lose (test/Manipulation.t.sol, Safety.t.sol, Conditions.t.sol). Not audited yet.
      </p>
    </>
  );
}

function Landscape() {
  const rows = [
    ["What you can set", "Presets (Revert, Krystal); price and time exits (KyberSwap)", "Your own strategy: conditions, steps, moves to another pool and back, your own condition contract"],
    ["Positions you already hold", "Yes", "Yes: bring a Uniswap v3 or v4 position under a strategy"],
    ["Where it runs", "The platform’s own vaults or pools", "Any Uniswap v4 pool of listed tokens, with or without our hook"],
    ["What it trusts", "Often the pool price, or the operator", "A pool’s price only near Chainlink; no step sells into a push"],
    ["Who runs it", "Usually the platform’s own bot", "Any keeper, paid the fee you set"],
    ["Before you commit", "No replay of your strategy", "Replay on real history, exactly as the contract runs"],
  ];
  return (
    <>
      <Head eyebrow="What exists today" title={<>Presets elsewhere. <em>Yours here.</em></>} />
      <div className="ls three">
        <div className="ls-h in" style={d(200)}>
          <span />
          <span>Today’s LP automation tools</span>
          <span>Alucard</span>
        </div>
        {rows.map((r, k) => (
          <div key={r[0]} className="ls-row in" style={d(320 + k * 130)}>
            <span className="ls-k">{r[0]}</span>
            <span className="ls-them">{r[1]}</span>
            <span className="ls-us">{r[2]}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ the deck */

export type Slide = {
  id: string;
  title: string;
  C: (p: { step: number }) => ReactNode;
  notes: string;
  /** parts revealed one click at a time */
  steps?: number;
  /** after the close: for questions */
  backup?: boolean;
};

export const SLIDES: Slide[] = [
  {
    id: "night",
    title: "3:12 AM",
    C: Night,
    steps: 3,
    notes: "(Lights down.) 3:12 in the morning. ETH falls 9 percent. [click] Your liquidity is still sitting in the pool, and you are asleep. [click] So who moves it? Today, nobody.",
  },
  {
    id: "cover",
    title: "Alucard",
    C: Cover,
    notes: "That is the problem we solve. Hi, I’m Roshan. This is Alucard: your Uniswap position, with your own rules. I built it at the Uniswap Hook Incubator, and this week I extended it so an AI agent can research and run it for you, without ever holding your money.",
  },
  {
    id: "origin",
    title: "Built at UHI11, extended for agents",
    C: Origin,
    notes: "Continuity: Alucard started at UHI11, the Uniswap Hook Incubator. There I built the hook, the strategy builder, the Chainlink guard, keepers and the backtest; that code is under review there and stays unchanged. At Agentic Markets I built on top of it for agents: an MCP server and skill, research runs, playbooks, bringing existing Uniswap positions, and a link the owner opens to sign.",
  },
  {
    id: "problem",
    title: "The problem",
    C: Problem,
    steps: 2,
    notes: "First, the problem Alucard solves. In the first half of 2026, about 30% of concentrated liquidity sat out of range, earning nothing. Out of range you earn no fees, the pool has turned your position into the token that fell, and someone has to watch. [click] Why? On Uniswap a position has two buttons: add and remove. Nothing to set, nothing to trigger.",
  },
  {
    id: "idea",
    title: "The idea",
    C: Idea,
    notes: "So Alucard lets you tell your position what to do: if this happens, do that. Park it in a stablecoin pool when the price falls out of range and bring it back; leave when fees dry up; or your own condition contract.",
  },
  {
    id: "flow",
    title: "From a chat to a signed position",
    C: Flow,
    steps: 4,
    notes: "Here’s what it looks like. You ask your agent, in Claude or ChatGPT or Cursor. It researches with our tools: checks the strategy, replays it over many windows of real swaps, and runs research that picks on April to July and scores only on August to October, so it can’t just fit the past. [click] It gives you one link: only the suggestion, no wallet, no calldata, with a checksum. [click] You open it in the app: the strategy in words, its replay, the deposit, what an exit would cost. You can change the amount. [click] You connect your wallet; the app builds the calls for it, decodes each one, and you sign.",
  },
  {
    id: "drop",
    title: "While you sleep",
    C: Drop,
    steps: 3,
    notes: "Back to that night, with two LPs. [click] The first has no strategy: the price leaves the range, fees stop, the pool turns the position into the token that fell, and nothing happens until morning. [click] The second signed a strategy before bed. The next ordinary swap crosses the level, Uniswap calls our hook, Chainlink confirms the price, and the whole group exits in that same swap. No bot, nobody awake. Here is how that works.",
  },
  {
    id: "hook",
    title: "How the hook works",
    C: HookFilm,
    notes: "(The film plays by itself, 42 seconds. R replays, P pauses.) This is the hook from UHI11. LPs with the same exit share one position. When an ordinary swap crosses their level, Uniswap calls our hook before the swap ends: it checks Chainlink and withdraws the whole group in one go, so it costs the same for one LP or 500. The trader gets the gas back. Longer strategies run through keepers; Chainlink guards both.",
  },
  {
    id: "backtest",
    title: "The backtest",
    C: Backtest,
    steps: 3,
    notes: "And before any money moves, you replay the strategy. [click] Every real mainnet swap, your rules exactly as the contract runs them, within 0.1% of the contract’s money. [click] Honest result: the move template won 7 of the 9 windows where it ran, all in the May–June fall, and trailed over the full 180 days. It does what you tell it; the replay shows when that helps. That replay is what the agents use now.",
  },
  {
    id: "alerts",
    title: "Alerts",
    C: AlertsSlide,
    steps: 3,
    notes: "Alerts. The contracts already run your stops while nobody watches, but you still want to know. A watcher reads Chainlink, your ranges, steps and claims. This is a real one from today: my shared position number 6 exited inside a swap and its tokens are waiting. [click] The alert is published to a Hedera Consensus Service topic: message number 1, ordered and timestamped by consensus, public, and nobody, not even us, can change it. [click] My agent is subscribed to that topic through the mirror node stream, or checks it with get_alerts. It wakes up, tells me in plain words, and gives me the one-line link. No app to install: the agent is the inbox.",
  },
  {
    id: "playbook",
    title: "Playbooks",
    C: Playbook,
    notes: "And if you want the agent to keep managing it: a playbook. You approve a book of two to eight strategies. The agent may switch between them, after a cooldown you set and up to a daily limit. It can never write a strategy, move a token, or switch while one is acting. The position is in your own vault, and you can override, remove the agent, or close at any time. We tested it live on both testnets with a fresh agent key.",
  },
  {
    id: "agent-safety",
    title: "Safe for agents",
    C: AgentSafety,
    notes: "We looked at how signing has gone wrong before. A prompt injection can’t make the agent sign: it never does, and the page refuses calls that aren’t Alucard’s. A link changed in passing is refused by its checksum. Bybit’s signers trusted a screen that showed them the wrong thing; our page reads every call from its own data, and your wallet simulates it too. A stolen agent key can only switch inside your book. And research reports the held-out score, so agents can’t sell you an overfit backtest.",
  },
  {
    id: "uniswap",
    title: "Why this is good for Uniswap",
    C: ForUniswap,
    notes: "Why this matters for Uniswap. Liquidity keeps working instead of sleeping out of range. Hooks do real work inside ordinary swaps. It runs on any v4 pool of listed tokens. Positions people already hold on v3 and v4 come back into v4 under a strategy. And any agent can now manage Uniswap liquidity safely through one MCP server, in the same plugin layout as Uniswap’s own uniswap-ai, picking up where its liquidity planner stops.",
  },
  {
    id: "proof",
    title: "Built",
    C: Proof,
    notes: "All of it is live on Ethereum Sepolia and Unichain Sepolia. 277 contract tests, attacks included; 12 MCP tools, none of which can sign; and the builder and the contract agree on all 48,181 strategy shapes. The agent flow was tested end to end on both testnets with real transactions.",
  },
  {
    id: "next",
    title: "What’s next",
    C: Next,
    notes: "Next: an audit and mainnet. For agents: switches signed with the agent’s reasons and evidence, a notice period the owner can veto, and a gallery of strategies ranked by held-out research, not by their best backtest.",
  },
  {
    id: "close",
    title: "Thank you",
    C: Close,
    notes: "That’s Alucard. First built at UHI11 for people, now for agents too: they research and propose, you sign, the contracts enforce. The app, the MCP server and the code are public. Thank you.",
  },
  {
    id: "agents",
    backup: true,
    title: "The agent question",
    C: AgentQuestion,
    notes: "Now the agent part. Agents are good at exactly this work: watching, researching, adjusting. But today you either give an agent your key, and one injected prompt can sign your position away, or you put your money in someone else’s vault and run their strategy. Alucard takes a third way: the agent proposes, you sign, and the contracts enforce every limit.",
  },
  {
    id: "attacks",
    backup: true,
    title: "Every attack, and what stops it",
    C: Attacks,
    notes: "For questions on safety: every attack we know of became a test the attacker must lose. A pool’s price only counts near Chainlink, every swap fills within your slippage or waits, the keeper fee is yours and capped, admin changes wait two days, and nothing runs on an old price. Not audited yet; that’s next.",
  },
  {
    id: "landscape",
    backup: true,
    title: "What exists today",
    C: Landscape,
    notes: "For questions on alternatives: today’s tools give a short menu inside their own vaults, run by their own bot, with no replay. Alucard runs your own strategy on any v4 pool of listed tokens, any keeper can run it, and you replay it first.",
  },
  {
    id: "compare",
    backup: true,
    title: "How it compares",
    C: Why,
    notes: "I looked for a way to do this. Revert and Krystal give presets: exit, re-range, compound. KyberSwap’s Smart Exit only exits, on price and time. Vaults run someone else’s strategy. We found none that moves into another pool and comes back by your own rule, takes your own condition contract, or replays the whole strategy first. Exits inside swaps are not only ours: Revert’s v4 hook exits single positions there; ours withdraws a whole group at once. They are audited and on mainnet; we are not yet.",
  },
  {
    id: "when",
    backup: true,
    title: "When",
    C: When,
    steps: 4,
    notes: "So: when. The simplest trigger is this pool’s price, or leaving my range. [click] But it doesn’t have to be our pool: point it at the price in another pool, or at Chainlink. [click] Then time, fees earned, the fee rate, a turn from the high. [click] And if none of those is enough…",
  },
  {
    id: "own",
    backup: true,
    title: "Your own condition",
    C: Cards,
    notes: "…write your own. Implement one function that answers yes or no, and paste the contract’s address. It can read any external factor: a depeg, volatility, a vote. Unlimited possibilities, and it only decides when; it can’t touch the money.",
  },
  {
    id: "build",
    backup: true,
    title: "Build it",
    C: Build,
    steps: 3,
    notes: "Building one takes a minute. Take a WETH/USDC position as an example. [click] If WETH falls out of the range, move into USDT/USDC, and come back when it’s back. [click] If it rises, take 25% profit, up to four times. That’s the whole strategy. A step can also wait until its condition has lasted, so a wick doesn’t fire it. You can also just say it to the assistant.",
  },
  {
    id: "position",
    backup: true,
    title: "Your position",
    C: Position,
    steps: 4,
    notes: "And you always know what it’s doing. In range, earning. [click] The price falls out: the side is ready, any keeper runs it. [click] Now the money is in USDT/USDC, earning there, and you can see how far WETH is from coming back. [click] WETH recovers: back in the same range, ready for next time.",
  },
];
