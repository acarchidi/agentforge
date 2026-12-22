/**
 * proceed / caution / avoid for one token, shared by preflight and trade-check.
 *
 * The composite score measures the risks we can see. A low score with half the
 * data missing used to read as "safe", so "proceed" now needs positive evidence:
 * a labeled low-risk token, or verified source plus deep liquidity. Everything
 * else is at best "caution", with the gap spelled out.
 */

import type { TokenRiskMetricsOutput } from '../../schemas/tokenRiskMetrics.js';
import { getRegistry } from '../../registry/lookup.js';

export type TokenVerdict = 'proceed' | 'caution' | 'avoid';

/** Liquidity an unlabeled token needs before we call it fine to trade. */
export const PROCEED_MIN_LIQUIDITY_USD = 1_000_000;
/** Same pattern the launch feed uses: plenty of buys, essentially no sells. */
const HONEYPOT_MIN_BUYS = 20;

type Metrics = Pick<TokenRiskMetricsOutput, 'overallRisk' | 'permissions' | 'liquidity'>;

export function tokenVerdict(address: string, chain: string, m: Metrics): { verdict: TokenVerdict; trusted?: string; gaps: string[] } {
  const { score, level } = m.overallRisk;
  const known = getRegistry().lookup(address, chain);
  if (known && (known.riskLevel === 'safe' || known.riskLevel === 'low')) {
    return { verdict: 'proceed', trusted: known.name, gaps: [] };
  }

  const { buys24h, sells24h, totalLiquidityUsd } = m.liquidity;
  if (buys24h !== undefined && sells24h !== undefined && buys24h >= HONEYPOT_MIN_BUYS && sells24h * 20 <= buys24h) {
    return { verdict: 'avoid', gaps: [`${buys24h} buys but only ${sells24h} sells in 24h: holders may be unable to sell (honeypot pattern)`] };
  }
  if (level === 'critical' || score >= 75) return { verdict: 'avoid', gaps: [] };

  const gaps: string[] = [];
  if (m.permissions.permissionRisk === 'unknown') gaps.push('Contract source is not verified, so owner powers are unknown');
  if (totalLiquidityUsd === undefined) gaps.push('No liquidity found on any indexed exchange');
  else if (totalLiquidityUsd < PROCEED_MIN_LIQUIDITY_USD) {
    gaps.push(`Unlabeled token with $${Math.round(totalLiquidityUsd).toLocaleString('en-US')} of liquidity; not enough evidence to call it safe`);
  }
  if (gaps.length) gaps.push('Not tested: whether this token can be sold after buying');
  return { verdict: gaps.length || level === 'high' || score >= 50 ? 'caution' : 'proceed', gaps };
}
