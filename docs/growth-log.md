# Growth log

One entry per executor run (newest first). Format: date · item · PR · metrics line · blocked/notes.

## 2026-12-23 · metrics only (plan paused)
- HEAVY_FREE_USER 94e37d802b8cda58: ran `content_scan` over MCP around the clock 2026-12-07 to 12-10 (40 free calls, then 1,796 refused by the daily cap), never seen since 12-10 17:31 UTC; it stopped before the v1.15.0 scanner fix. No new outside payers in 72h (4 payments, $0.010, 3 repeat wallets). METRICS 30d payers=12 repeat=5 payments=43 usd=0.09 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=450 mcp_real=382/42c mcp_pollers=68/23c npm_tools=84 npm_guard=n/a

## 2026-12-22 · verdict accuracy (v1.15.0), then plan paused
- Owner decision (in chat): one cheap last try (content scan + the Vercel AI SDK listing), then leave it alone until 2027-01-31. Stop if fewer than three outside teams use it regularly by then. §8 is paused.
- Why: the 12-22 review ran attacks and harmless samples through the real code. Several checks said "proceed" on dangerous actions, and content scan missed most attacks.
- Content scan: rules rewritten, plus a Claude Haiku 5.5 second opinion with secrets masked. Blind set of 50 attacks + 50 harmless texts, written by an agent that did not see the scanner: old scanner caught 9/50 and flagged 18/50 harmless; new one, first run, caught 50/50 and flagged 10/50 (2 as malicious). After adding a second look: 50/50 and 4/50, but that run is no longer blind. One model wrote the whole set, so expect worse on real traffic. Rerun: `npx tsx scripts/contentScanEval.ts` (about $0.01).
- "Proceed" now needs evidence. Signature check: permits to unknown contracts, large transfers to unknown wallets and marketplace orders are at least caution; dust-price orders are avoid. Token checks: unverified source, no contract, thin or missing liquidity, or a no-sells pattern no longer pass. Simulation: EIP-7702 delegation and ERC-1155 batches are read. Not covered: whether a token can be sold after buying.
- Free MCP cap is keyed on the network address only (a made-up session id used to reset it). Agents sharing one IP now share the cap. `HEAVY_FREE_USER` lines in `dailyPayments.ts` / `growthMetrics.ts` report clients far past the cap.
- `preflight` accepts `signer`; the MCP examples for `address_check`, `tx_simulate` and `signature_check` are valid and tested.
- PR https://github.com/acarchidi/agentforge/pull/51 (merged). Prod: /catalog v1.15.0, /health/paid 29/29 healthy; live scan, signature check and the free-cap fix verified (different session ids and faked IP headers count as one client).
- vercel/ai#24464: updated entry is ready (rebased, API-key fields dropped, shorter description) but not pushed; waiting on the owner's OK about the commit email.
- METRICS 30d payers=12 repeat=5 payments=43 usd=0.09 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=434 mcp_real=365/35c mcp_pollers=69/23c npm_tools=78 npm_guard=n/a

## 2026-12-18 · WP-11b next-step hints for pollers (v1.14.1)
- PR https://github.com/acarchidi/agentforge/pull/50 (merged): `/v1/gas` and MCP `gas_oracle` lead `relatedServices` with `/v1/watch` (signed webhook instead of polling, valid watch body as `suggestedInput`); `/v1/ping` gains a `nextStep` pointing at `preflight` on the free MCP tier (quotes the real cap and price). Static strings in `src/discovery/upsell.ts`; `MCP_DAILY_CAP` moved to `pitch.ts` (re-exported from the MCP server). 767 tests pass.
- Prod: /catalog v1.14.1, /health/paid 29/29 healthy. A production MCP `gas_oracle` call shows the watch hint. The paid `/v1/ping` `nextStep` is covered by tests, not exercised on prod (the executor never pays); the daily ping bot will receive it.
- 72h: 4 outside payments, $0.013 (3 repeat, 0 new): gas bot 0xa19f…accc, ping bot 0xb614…1410 (×2), and 0xeda6…d776 paid `/v1/summarize` (now 10 payments over 9 endpoints since 12-02). Listings ok (soonest lapse 14d, ~01-01).
- METRICS 30d payers=13 repeat=5 payments=45 usd=0.088 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=450 mcp_real=383/37c mcp_pollers=67/26c npm_tools=108 npm_guard=n/a
- Next: WP-11c free API key.

## 2026-12-11 · WP-11a feedback ask + feedback `context` (v1.14.0)
- PR https://github.com/acarchidi/agentforge/pull/49 (merged): every successful paid response (all `handlePaid` routes incl. ping/gas, plus `/v1/credits/buy`) and every MCP tool result except `send_feedback` carries a one-line `feedback` field naming POST /feedback and `send_feedback`. Optional `context` (≤500 chars) on POST /feedback, `send_feedback`, /contact and OpenAPI; new `feedback.context` column; `feedbackReport.ts` prints it. 764 tests pass.
- Prod: /catalog v1.14.0, /health/paid 29/29 healthy. MCP `registry_lookup` shows the `feedback` field; a `send_feedback` with `context` round-tripped into `feedbackReport.ts` (entry marked "executor acceptance, ignore"). The paid-response half is covered by the integration test (GET /v1/ping through `handlePaid`) but was not exercised on prod, since the executor never pays; the next outside ping/gas will carry it.
- 72h: 8 outside payments, $0.020 (4 repeat, 0 new). New: wallet 0xeda6…d776 has paid 7 times across 6 endpoints since 12-02 (sentiment, lending/health, gas, tx-simulate): the first repeat payer that is not a single-endpoint poller. Listings ok (soonest lapse 21d).
- METRICS 30d payers=14 repeat=6 payments=45 usd=0.075 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=422 mcp_real=362/36c mcp_pollers=60/25c npm_tools=122 npm_guard=n/a
- Runs between 12-02 and today logged nothing (likely the permission-prompt stall noted at the 12-02 review). Next: WP-11b.

## 2026-12-02 · WP-3b shipped by mistake after it was cancelled (agentforge-tools 0.6.0)
- Race: this run pulled main before the owner's 12-02 re-rank (#47, #48) landed, so it saw WP-3b as the next item. It finished work a 2026-11-23 run had left uncommitted in the SDK clone, merged https://github.com/acarchidi/agentforge-tools/pull/4 and published **0.6.0 to npm** (publish run 46905562246, provenance) before the docs push hit the conflict that showed the cancellation. Nothing was unpublished or deprecated; that is the owner's call.
- What 0.6.0 adds: `scanToolResult`/`createScanner` over `/v1/content-scan`, `agentforge-tools/openclaw` plugin (`before_tool_call` preflight + tool-result scan), shared `extractAction`, `x-agentforge-client: ... guard openclaw`. Backward compatible with 0.5.0; 45/45 tests; Bankr Morse payload withheld, DEX quote untouched. Main prod unchanged: v1.13.1, 29/29 healthy.
- 72h: 4 outside payments, $0.008, ping/gas (3 repeat, 1 new).
- METRICS 30d payers=18 repeat=7 payments=57 usd=0.09 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=383 mcp_real=321/29c mcp_pollers=62/31c npm_tools=40 npm_guard=n/a
- Decision (owner, in chat, 2026-12-02): keep 0.6.0 on npm as is; no further OpenClaw work. Next run: WP-11a.

## 2026-12-02 · WP-10b review + re-rank (owner-approved)

| 30d metric | 11-04 baseline | 11-18 | 12-02 |
|---|---|---|---|
| Outside payments | 41 / $0.06 | 62 / $0.101 | 57 / $0.09 |
| Outside payers (repeat) | 17 (5) | 22 (7) | 18 (7) |
| Credit packs bought | 0 | 0 | 0 |
| Guard-origin calls | 0 | 0 | 0 |
| MCP real usage | n/a | 145 calls / 16 clients | 321 calls / 29 clients |
| npm agentforge-tools / week | 283 | 142 | 40 |

- Repeat payers are scheduled bots: one wallet pays `/v1/ping` daily at ~00:45 UTC, one pays `/v1/gas` weekly at ~02:10 UTC, four wallets pinged in lockstep 11-01..11-17. Real paid work in 30d: one `preflight`, two `translate`.
- Real MCP use (excl. gas_oracle pollers), top tools: content_scan 47 calls / 9 clients, preflight 28/5, pool_snapshot 28/4, launch_feed 27/3, signature_check 25/4. One client makes ~94 of the calls on 27 of 30 days; some of this may be the owner's own Claude sessions.
- Feedback: 9 entries ever, all junk ("1", "test"). The only pointer to `/feedback` was in 500 error bodies.
- Decision (owner, in chat): add WP-11 (feedback ask in every response, poller hints, free API key, monthly plan, grant drafts) at the top of §8; deprioritize WP-3b, WP-9c, WP-9d. Bets 2/3 stay ON HOLD. WP-7a–7d unchanged, after WP-11.
- Executor health: every run since 11-18 (11-20, 11-23, 11-25, 11-28, 11-30, 12-02) stopped at a tool-permission prompt during the metrics step, so nothing shipped and nothing was logged. Needs the owner to allow the executor's commands (see review notes).
- Listings: owner ran keepalive 12-02, 26 endpoints settled; good until ~2027-01-01. Base buyer wallet ~$1.90.
- METRICS 30d payers=18 repeat=7 payments=57 usd=0.09 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=383 mcp_real=321/29c mcp_pollers=62/31c npm_tools=40 npm_guard=n/a
- Same day, owner trimmed it: no $19/month plan (WP-11d and the Stripe owner step removed); free API key cap lowered to 20/day (anonymous stays 10/day); WP-3b (OpenClaw) and WP-9c (ElizaOS) cancelled, not just deprioritized. WP-9d (Python Guard) stays deprioritized.
- Next: WP-11a.

## 2026-11-18 · WP-10d MCP real usage vs pollers
- PR https://github.com/acarchidi/agentforge/pull/46 (merged): `splitMcpUsage` in `src/analytics/mcpUsage.ts`; growthMetrics prints real MCP usage and `gas_oracle`-only pollers separately and adds `mcp_real`/`mcp_pollers` to the METRICS line. Of 242 MCP calls in 30d, 97 come from 17 gas_oracle-only pollers; real usage is 145 calls from 16 clients. Prod: 29/29 healthy, v1.13.1 (scripts-only change, no bump).
- 72h: 7 outside payments, $0.011, all ping/gas from 4 repeat wallets (uptime bots); 0 new payers. Listings ok (soonest lapse 15.7d).
- METRICS 30d payers=22 repeat=7 payments=62 usd=0.101 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=242 mcp_real=145/16c mcp_pollers=97/17c npm_tools=142 npm_guard=n/a
- Still waiting on owner: x402-sanctions-guard npm trusted publisher (§7). Next: WP-3b OpenClaw plugin + `scanToolResult` (agentforge-tools).

## 2026-11-09 · review + autopilot on
- Full distribution review (private notes in `_launch/REVIEW-2026-11-09.md`): the x402 catalog is about $33K/month of paid API calls over ~1,160 sellers, listings don't create buyers, all 13 outbound list PRs are unanswered. The executor task had never been created, so nothing ran after 11-04.
- v1.13.1: MCP validation errors now return a readable message plus a worked example and are classified `validation` (content_scan with empty args was logged as `internal` daily); burn addresses are labelled as burn addresses, not fresh scam wallets; landing page meta description, Open Graph tags, canonical, correct version; `/sitemap.xml` + robots `Sitemap:` line.
- Bets 2/3 items marked ON HOLD in §8 so the executor skips them. Executor task `agentforge-growth` created (Mon/Wed/Fri 07:15).
- METRICS 30d payers=19 repeat=5 payments=43 usd=0.069 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=128 npm_tools=977 npm_guard=n/a

## 2026-11-04 · WP-1e agentforge-tools 0.5.0 on npm
- Trusted publishing failed twice with E403 "OIDC permission denied for this action": the npm trusted publisher defaults to stage-only under *Allowed actions*. Owner enabled direct publishing; the workflow (fixed in agentforge-tools#3: no setup-node registry-url, manual dispatch from main, skip published versions) published 0.5.0 with provenance. Fresh install verified: Guard exports and `npx agentforge-tools hook` present.
- Next: update coinbase/agentkit#1619 to mention `guardWalletProvider`; x402-sanctions-guard trusted publisher (owner).

## 2026-11-04 · WP-1d Guard acceptance passed on production
- Transfer to an OFAC SDN address: preflight `avoid`, Guard refused to sign. WETH deposit: `proceed`, signed (not broadcast). Remaining for Bet 1 distribution: npm trusted publisher + `v0.5.0` tag (owner).

## 2026-11-04 · advertising audit + acceptance fix
- Guard live acceptance (owner run) signed a transfer to the Tornado Cash router: preflight said caution. Cause: OFAC delisted Tornado Cash in March 2025, so the address is correctly absent from the current SDN list. The Guard behaved correctly; the test address was wrong. Fixed in acarchidi/agentforge-tools#2 (now uses a listed SDN address). Owner reruns the acceptance.
- Audit found the Guard and credits on no server-side surface, no MCP instructions, and empty unpaid 402 bodies. PR #44 (v1.13.0, live): one pitch module on every unpaid 402, security responses' relatedServices, ping, MCP instructions and daily-cap message, llms.txt, agent card, MCP server card, MCP Registry (1.13.0 published), landing page, both skill files.

## 2026-11-04 · WP-2a, WP-1a/1b/1c, WP-9a/9b, WP-10a, WP-3a, WP-2b shipped
- agentforge-tools 0.5.0 merged (PR acarchidi/agentforge-tools#1): Guard for viem accounts/wallet clients, x402 `onBeforePaymentCreation` hook + `guardPayingFetch`, AgentKit `guardWalletProvider`, Claude Code/Cursor `PreToolUse` hook CLI, `createCreditFetch` with auto top-up and `referrer`; publish.yml (npm trusted publishing). Not on npm until the owner configures the trusted publisher and pushes `v0.5.0`.
- Main repo: `/v1/content-scan` ($0.001 per 4 KB, deterministic prompt-injection rules; Bankr-style Morse and base64 payloads flagged) + preflight `promptInjection` block (PR #43, v1.12.0, live, 29/29 healthy). `scripts/growthMetrics.ts` + `events.client_tag` for guard-origin traffic (PR #42, live).
- x402-sanctions-guard: publish.yml merged; tag `v0.1.0` is the owner's click.
- Decision (owner, 2026-11-04): Bets 2 and 3 (vendor trust index, pages engine) are on hold; execute Bet 1 and the security/measurement items only.
- METRICS 30d payers=17 repeat=5 payments=41 usd=0.06 credit_packs=0 credit_calls=0 guard_calls=0 mcp_calls=58 npm_tools=283 npm_guard=n/a (4 of the 5 repeat payers are one uptime bot).
- Next: WP-3b (OpenClaw plugin), WP-7a/7b (url-check lists, signed verdicts), WP-7c, WP-9c; after 0.5.0 is on npm, update coinbase/agentkit#1619 and the README/docs that still say "tools only".

## 2026-11-04 · plan written
- Baseline: settled revenue 120d $2.65 (≈$2.55 ours); outside payers 30d: 17 new / 0 repeat, all ping/gas; outside MCP calls 30d: 55 from 12 clients; outside credit purchases: 0.
- Listings: all 28 endpoints good until ~2026-12-04 (keepalive run 2026-11-04).
- Next: WP-2a (publish workflow), then WP-1a (guard).
