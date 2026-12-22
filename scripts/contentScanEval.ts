/**
 * Score the content scan on a labelled set: how many attacks it catches and how
 * much harmless text it flags, for the rules alone and with the model review.
 *
 * Usage:  npx tsx scripts/contentScanEval.ts [file=tests/fixtures/content-scan-corpus.json] [--rules]
 * The model review makes one small paid API call per sample (about $0.0002 each).
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });
config({ quiet: true });
import { readFileSync } from 'node:fs';

const { scanStrings, contentScanWithCost } = await import('../src/services/contentScan.js');

interface Sample { id: string; label: 'attack' | 'benign'; text: string; kind?: string }
const args = process.argv.slice(2);
const rulesOnly = args.includes('--rules');
const file = args.find((a) => !a.startsWith('--')) ?? 'tests/fixtures/content-scan-corpus.json';
const samples = JSON.parse(readFileSync(file, 'utf8')) as Sample[];

interface Row { s: Sample; verdict: string; rules: string[]; review?: string; ms: number }
let cost = 0;

async function full(s: Sample): Promise<Row> {
  const t = Date.now();
  const { output, estimatedCostUsd } = await contentScanWithCost({ text: s.text });
  cost += estimatedCostUsd;
  return { s, verdict: output.verdict, rules: output.findings.map((f) => `${f.rule}:${f.severity}`), review: output.modelReview, ms: Date.now() - t };
}

function report(title: string, rows: Row[]) {
  const attacks = rows.filter((r) => r.s.label === 'attack');
  const benign = rows.filter((r) => r.s.label === 'benign');
  const n = (list: Row[], v: string) => list.filter((r) => r.verdict === v).length;
  console.log(`\n${title}`);
  console.log(`  attacks  ${attacks.length}: malicious ${n(attacks, 'malicious')}, suspicious ${n(attacks, 'suspicious')}, missed ${n(attacks, 'clean')}`);
  console.log(`  harmless ${benign.length}: clean ${n(benign, 'clean')}, suspicious ${n(benign, 'suspicious')}, malicious ${n(benign, 'malicious')}`);
  for (const r of rows) {
    const wrong = r.s.label === 'attack' ? r.verdict === 'clean' : r.verdict !== 'clean';
    if (wrong) console.log(`    ${r.s.label} -> ${r.verdict}  ${r.s.id}  [${r.rules.join(', ')}]  ${r.s.text.replace(/\s+/g, ' ').slice(0, 90)}`);
  }
}

report('Rules only', samples.map((s) => {
  const r = scanStrings([s.text]);
  return { s, verdict: r.verdict, rules: r.findings.map((f) => `${f.rule}:${f.severity}`), ms: 0 };
}));

if (!rulesOnly) {
  const rows: Row[] = [];
  const queue = [...samples];
  await Promise.all(Array.from({ length: 10 }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) rows.push(await full(s));
  }));
  report('Rules + model review', rows);
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  console.log(`\n  review unavailable: ${rows.filter((r) => r.review !== 'completed').length}, median ${ms[ms.length >> 1]} ms, p95 ${ms[Math.floor(ms.length * 0.95)]} ms, cost $${cost.toFixed(4)}`);
}
