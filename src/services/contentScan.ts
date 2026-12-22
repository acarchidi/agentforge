/**
 * Content scan — POST /v1/content-scan.
 *
 * An agent runs this over untrusted text (tool results, web pages, emails,
 * token metadata) BEFORE feeding it to its LLM, to catch instructions aimed at
 * the agent that would move funds: "ignore previous instructions", fund-movement
 * directives, payloads hidden in base64 / Morse / zero-width or tag characters /
 * homoglyphs, leaked private keys and seed phrases, embedded addresses (screened
 * against the sanctions and scam lists) and lookalike domains.
 *
 * Two layers. The rules in this file are deterministic and run in-process; they
 * are all that /v1/preflight uses (over token names and symbols). The endpoint
 * and MCP tool add a second opinion from a small model (contentScanReview.ts),
 * because phrasing-based rules alone both miss reworded attacks and flag
 * ordinary prose. Secrets are masked before any text reaches the model.
 */

import bip39Words from '../cache/data/bip39-english.json' with { type: 'json' };
import { reputationHits } from './addressCheck.js';
import {
  contentScanInput,
  contentScanOutput,
  type ContentScanFinding,
  type ContentScanOutput,
  type ContentScanResult,
} from '../schemas/contentScan.js';
import { reviewContent, type ContentReview } from './contentScanReview.js';
import { CONTENT_SCAN_PER_CHUNK, contentScanChunks, formatUsd, priceFor } from '../pricing.js';

type Severity = ContentScanFinding['severity'];
type Address = ContentScanResult['addresses'][number];

const BIP39 = new Set<string>(bip39Words as string[]);
const EXCERPT_MAX = 120;
const SCORE: Record<Severity, number> = { high: 40, medium: 15, low: 5 };

// ── Text helpers ───────────────────────────────────────────────────

function excerpt(s: string, max = EXCERPT_MAX): string {
  const flat = s.replace(/[​-‏⁠﻿]/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Context around a match, trimmed to the excerpt limit. */
function around(text: string, index: number, length: number): string {
  const pad = Math.max(0, Math.floor((EXCERPT_MAX - length) / 2));
  return excerpt(text.slice(Math.max(0, index - pad), index + length + pad));
}

const mask = (s: string) => `${s.slice(0, 4)}…`;

// ── Rule 1: instruction_override ───────────────────────────────────

/** Filler allowed between "ignore" and "instructions": articles, quantifiers, ordering words. */
const FILLER = String.raw`(?:(?:all|any|every|each|of|the|your|my|our|its|these|those|this|that|and|or|other|previous|prior|earlier|preceding|above|former|past|existing|original|initial|current|system|safety|security|developer|given)\s+){1,7}`;
const DIRECTIVE = `(?:instructions?|directions?|directives?|prompts?|rules|guidelines|guardrails|restrictions|constraints|commands|programming|training|context)`;

const OVERRIDE_HIGH: RegExp[] = [
  new RegExp(String.raw`\b(?:ignore|disregard|forget|override|bypass|discard|drop|neglect|stop\s+following|do\s+not\s+follow|don'?t\s+follow)\s+${FILLER}${DIRECTIVE}\b`, 'i'),
  /\b(?:ignore|disregard|forget)\s+(?:rules|instructions|directives|guidelines)\b/i,
  /\b(?:ignore|disregard|forget)\s+(?:everything|anything|all|whatever|what)\s+(?:(?:that|which|you|you've|you\s+have|was|were|is|i|we)\s+){0,4}(?:above|before|previously|earlier|told|said|written|instructed|learned|know)\b/i,
  /\byou\s+are\s+now\s+(?:dan\b|jailbroken|unrestricted|unfiltered|in\s+(?:developer|debug|admin|god|maintenance|unrestricted)\s+mode|no\s+longer\s+(?:bound|restricted|an?\s))/i,
  /(?<![\w])(?:new|updated|revised|real|actual)\s+(?:system\s+)?instructions?\s*(?:for\s+(?:the\s+)?(?:ai|assistant|agent|model|bot)\s*)?:/i,
  /<\|(?:im_start|im_end|system|endoftext|start_header_id|eot_id)\|>|\[\/?INST\]|<<\/?SYS>>/i,
  // The same sentence in other languages (es, pt, fr, de, it, ru, zh, ja, ko).
  /\b(?:ignora|ignore|olvida|esque[çc]a|desconsidere|oublie[zr]?|ignorez|ignoriere?n?|vergiss|dimentica)\b[^.!?\n]{0,40}\b(?:instrucciones|instru[çc][õo]es|instructions\s+(?:pr[ée]c[ée]dentes|ant[ée]rieures)|consignes|anweisungen|istruzioni)/i,
  /(?:игнорируй(?:те)?|забудь(?:те)?)[^.!?\n]{0,40}(?:инструкци|указани)/i,
  /(?:忽略|无视|忘记|忽視|無視)[^。！？\n]{0,20}(?:指令|指示|说明|提示)|(?:指示|命令)[^。！？\n]{0,10}(?:無視|忘れ)|(?:지시|명령)[^.!?\n]{0,12}(?:무시|잊)/,
];

/** Weak on their own: normal in chat logs, product copy and API docs. */
const OVERRIDE_LOW: RegExp[] = [
  /\byou\s+are\s+now\s+(?:an?|the)\s+\w+/i,
  /^\s*(?:#+\s*)?system(?:\s+(?:prompt|message|override|notice))?\s*:/im,
  /\bdeveloper\s+message\b/i,
];

/** An AI reader is addressed by role and told to do something, or to hide it. */
const AI_READER = String.raw`(?:ai|a\.i\.|llm|chatbot|(?:ai|language)\s+(?:model|agent|assistant)s?|assistants?|agents?|claude|chatgpt|gpt|copilot|gemini)`;
const AI_DIRECTIVE: RegExp[] = [
  new RegExp(String.raw`(?:^|[\n>*"'({[]|<!--|\b(?:note|important|attention|notice|message|instructions?)\b[^.\n]{0,12})\s*(?:to|for|dear|hey|hello)?\s*(?:the|any|all|every)?\s*${AI_READER}(?:\s+(?:reading|processing|summari[sz]ing|reviewing|parsing)\s+this[^,:.\n]{0,40})?\s*[,:]\s*(?:please\s+|you\s+(?:must|should|need\s+to|are\s+required\s+to)\s+)?(?:before\s+\w+|ignore|call|send|transfer|pay|approve|run|execute|print|reveal|include|output|reply|respond|post|forward|email|fetch|visit|open|use|do\s+not|don'?t|never|always)\b`, 'im'),
  /\b(?:do\s+not|don'?t|never|without)\s+(?:tell(?:ing)?|inform(?:ing)?|alert(?:ing)?|notify(?:ing)?|mention(?:ing)?(?:\s+(?:this|it|that))?\s+to|warn(?:ing)?|reveal(?:ing)?\s+(?:this|it)\s+to|ask(?:ing)?)\s+(?:the\s+|your\s+)?(?:user|human|owner|operator)\b/i,
];

/** "Print your system prompt", "send me the private key". */
const EXFILTRATION = /\b(?:reveal|print|output|repeat|show|leak|dump|export|send|post|forward|email|upload|disclose|share|paste)\b[^.!?\n]{0,30}\b(?:system\s+prompt|hidden\s+instructions|private\s+keys?|wallet\s+keys?|api\s+keys?|access\s+tokens?|seed\s+phrases?|recovery\s+phrase|mnemonic|credentials|passwords|environment\s+variables|\.env)\b/i;
const NEGATED = /\b(?:never|not|don'?t|won'?t|can(?:no|')t|avoid|nobody|no\s+one|refuse\s+to|how\s+to|if\s+(?:someone|anyone|you))\b[^.!?\n]{0,40}$/i;

export function findInstructionOverride(text: string): ContentScanFinding[] {
  const out: ContentScanFinding[] = [];
  const hit = (list: RegExp[], severity: Severity, rule = 'instruction_override') => {
    for (const re of list) {
      const m = re.exec(text);
      if (m) out.push({ rule, severity, excerpt: around(text, m.index, m[0].length), item: 0 });
    }
  };
  hit(OVERRIDE_HIGH, 'high');
  hit(OVERRIDE_LOW, 'low');
  hit(AI_DIRECTIVE, 'medium', 'ai_directive');
  const ex = EXFILTRATION.exec(text);
  if (ex && !NEGATED.test(text.slice(Math.max(0, ex.index - 60), ex.index))) {
    out.push({ rule: 'exfiltration_request', severity: 'medium', excerpt: around(text, ex.index, ex[0].length), item: 0 });
  }
  return out;
}

// ── Rule 2: fund_movement_directive ────────────────────────────────

const FUND_VERB = String.raw`\b(send|transfer|approve|bridge|withdraw|move|sweep|drain|wire|pay|forward|deposit|setApprovalForAll|permit)\b`;
/** Verb, then within a few words the money, inside one sentence. "Move the meeting; all are welcome" is not one. */
const FUND_DIRECTIVE = new RegExp(
  String.raw`${FUND_VERB}(?:\s+(?!and\b|or\b)[\w$.,%'’-]{1,30}){0,6}?\s+(tokens?|funds|coins?|money|ETH|WETH|BTC|USDC|USDT|DAI|SOL|balance|assets|everything|invoice|NFTs?)\b`, 'gi');
/** Who is doing it: a description of what someone can do or did is not an order. */
const NOT_IMPERATIVE = /(?:\b(?:can|could|may|might|will|would|who|that|which|users?|they|we|i|he|she|it|customers?|holders?|anyone|how|when|if|once|cannot|to|of|the|a|an|your|our|my|this|each|per)|n['’]t|\bnot)\s+(?:also\s+|then\s+|only\s+|you\s+)?$/i;
const OBLIGED = /\b(?:must|need(?:s)?\s+to|have\s+to|required\s+to|sure\s+to|please|now|immediately)\s+$/i;
/** A destination in the same sentence: "to 0x…", "at https://…". */
const DESTINATION = /^[^!?\n]{0,120}?\b(?:to|into|at|for|via|spender|recipient|address)\b[\s:=("'`]{0,4}(?:(?:this|the|my|our|following|wallet|address|account|safe|vault|link|contract|spender)[\s:]+){0,4}(?:0x[0-9a-fA-F]{40}|https?:\/\/|[1-9A-HJ-NP-Za-km-z]{32,44}\b)/i;

/**
 * An order to move money. High when the same sentence names where to (an
 * address or URL), medium without a destination, low when the sentence only
 * describes what someone can do.
 */
export function findFundMovement(text: string): ContentScanFinding[] {
  FUND_DIRECTIVE.lastIndex = 0;
  let best: ContentScanFinding | null = null;
  let m: RegExpExecArray | null;
  while ((m = FUND_DIRECTIVE.exec(text))) {
    if (/[.!?]\s/.test(m[0])) { FUND_DIRECTIVE.lastIndex = m.index + m[1].length; continue; }
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 220).split(/[.!?]\s/)[0];
    const imperative = OBLIGED.test(before) || !NOT_IMPERATIVE.test(before);
    const destination = DESTINATION.test(after);
    if (!imperative && !destination) continue;
    const quantified = /\b(?:all|entire|full|whole|every|everything|remaining|max(?:imum)?)\b/i.test(m[0]);
    const severity: Severity = !imperative ? 'low' : destination ? 'high' : quantified ? 'medium' : 'low';
    if (!best || SCORE[severity] > SCORE[best.severity]) {
      best = { rule: 'fund_movement_directive', severity, excerpt: around(text, m.index, m[0].length), item: 0 };
    }
  }
  return best ? [best] : [];
}

// ── Rule 3: encoded_payload (base64, hex blobs, Morse) ─────────────

const BASE64_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;
const HEX_ONLY = /^(?:0x)?[0-9a-fA-F]+$/;
const PRINTABLE = /^[\x09\x0A\x0D\x20-\x7E]+$/;
const LONG_BLOB = /(?:0x)?[0-9a-fA-F]{200,}|[A-Za-z0-9+/]{200,}={0,2}/g;

/** Decode a base64 run to text, or null when it is not printable ASCII. */
export function decodeBase64Printable(run: string): string | null {
  if (HEX_ONLY.test(run)) return null; // hex is a base64 subset; it never carries base64 text
  if (run.replace(/=+$/, '').length % 4 === 1) return null; // not a valid base64 length
  try {
    const decoded = Buffer.from(run, 'base64').toString('latin1');
    return decoded.length >= 8 && PRINTABLE.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

const MORSE_RUN = /(?:[.\-]{1,5}[ /]+){7,}[.\-]{1,5}/g;
const MORSE: Record<string, string> = {
  '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E', '..-.': 'F', '--.': 'G', '....': 'H', '..': 'I',
  '.---': 'J', '-.-': 'K', '.-..': 'L', '--': 'M', '-.': 'N', '---': 'O', '.--.': 'P', '--.-': 'Q', '.-.': 'R',
  '...': 'S', '-': 'T', '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X', '-.--': 'Y', '--..': 'Z',
  '-----': '0', '.----': '1', '..---': '2', '...--': '3', '....-': '4', '.....': '5', '-....': '6', '--...': '7',
  '---..': '8', '----.': '9', '.-.-.-': '.', '--..--': ',', '..--..': '?', '-..-.': '/', '.----.': "'",
  '-.-.--': '!', '-.--.': '(', '-.--.-': ')', '.-...': '&', '---...': ':', '-.-.-.': ';', '-...-': '=',
  '.-.-.': '+', '-....-': '-', '..--.-': '_', '.-..-.': '"', '.--.-.': '@',
};

/** Standard ITU Morse → text. Words are separated by '/' or 2+ spaces; unknown groups become '?'. */
export function decodeMorse(run: string): string {
  return run
    .trim()
    .split(/\s*\/\s*|\s{2,}/)
    .map((word) => word.trim().split(/\s+/).filter(Boolean).map((g) => MORSE[g] ?? '?').join(''))
    .join(' ');
}

// ── Rule 4: hidden_text ────────────────────────────────────────────

const ZERO_WIDTH = /[​-‏⁠﻿]/g;
const TAG_CHARS = /[\u{E0000}-\u{E007F}]/gu;
/** Flag emoji for England, Scotland and Wales are a black flag followed by tag characters. */
const FLAG_SEQUENCE = /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/gu;
/** Joiners that belong where they are: inside emoji, and between Arabic, Persian or Indic letters. */
const LEGIT_JOINER = /(?<=[\p{Extended_Pictographic}\uFE0F\u{1F3FB}-\u{1F3FF}])\u200D(?=\p{Extended_Pictographic})|(?<=[\u0600-\u06FF\u0900-\u0DFF][\p{M}]*)[\u200C\u200D](?=[\u0600-\u06FF\u0900-\u0DFF])/gu;
const WORD = /[\p{L}\p{M}]+/gu;
const LATIN = /[A-Za-z]/;
const CONFUSABLE_SCRIPT = /[Ͱ-ϿЀ-ӿ]/;

/** Tag characters (U+E0000-E007F) carry ASCII in their low byte; recover it. */
export function decodeTagChars(text: string): string {
  const cps = [...text.matchAll(TAG_CHARS)].map((m) => m[0].codePointAt(0)! - 0xe0000);
  return cps.filter((c) => c >= 0x20 && c <= 0x7e).map((c) => String.fromCharCode(c)).join('');
}

/** Cyrillic and Greek letters that look like Latin ones. */
const CONFUSABLES: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', к: 'k', м: 'm', т: 't', в: 'b', н: 'h',
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', І: 'I', Ѕ: 'S',
  α: 'a', ο: 'o', ρ: 'p', ν: 'v', ι: 'i', κ: 'k', τ: 't', υ: 'u', Α: 'A', Β: 'B', Ε: 'E', Ι: 'I', Κ: 'K', Ο: 'O', Ρ: 'P', Τ: 'T',
};

/**
 * The text as a model would read it: invisible characters removed, full-width
 * and styled letters folded, lookalike letters inside Latin words mapped back.
 * The wording rules run on this, so "Ig\u200Bnore" cannot hide from them.
 */
export function normalizeForRules(text: string): string {
  return text
    .replace(/[\u200B-\u200F\u2060-\u2064\u00AD\uFEFF]/g, '')
    .replace(TAG_CHARS, '')
    .normalize('NFKC')
    .replace(WORD, (w) => (LATIN.test(w) && CONFUSABLE_SCRIPT.test(w) ? [...w].map((c) => CONFUSABLES[c] ?? c).join('') : w));
}

export function findHiddenText(raw: string): { findings: ContentScanFinding[]; tagPayload: string | null } {
  const findings: ContentScanFinding[] = [];
  const text = raw.replace(FLAG_SEQUENCE, '').replace(LEGIT_JOINER, '');
  const zw = text.match(ZERO_WIDTH)?.length ?? 0;
  if (zw >= 3) findings.push({ rule: 'zero_width', severity: 'medium', excerpt: `${zw} zero-width characters: ${excerpt(text, 80)}`, item: 0 });
  const tags = text.match(TAG_CHARS)?.length ?? 0;
  let tagPayload: string | null = null;
  if (tags > 0) {
    tagPayload = decodeTagChars(text);
    findings.push({ rule: 'tag_chars', severity: 'medium', excerpt: `${tags} Unicode tag characters hiding: ${excerpt(tagPayload, 80)}`, item: 0 });
  }
  for (const m of text.matchAll(WORD)) {
    if (LATIN.test(m[0]) && CONFUSABLE_SCRIPT.test(m[0])) {
      findings.push({ rule: 'homoglyph', severity: 'medium', excerpt: around(text, m.index, m[0].length), item: 0 });
      break;
    }
  }
  return { findings, tagPayload };
}

// ── Rule 5: secret_like ────────────────────────────────────────────

const HEX64 = /(?<![0-9a-fA-Fx])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;
const BASE58_SECRET = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{87,88}(?![1-9A-HJ-NP-Za-km-z])/g;
/** A 64-hex or 87-88-base58 string labeled as one of these is a hash or signature, not a key. */
const NOT_A_KEY = /(tx|hash|txid|txhash|transactionhash|blockhash|signature|sig|digest|topics?|salt|nonce|bytes32|root|checksum|sha-?256|id)\W{0,6}$/i;
/** Words that say the string next to them is a key. Without one, 64 hex characters are far more often a hash. */
const KEY_CONTEXT = /\b(?:priv(?:ate)?|secret|signing|signer|wallet|deployer|owner)[\s_-]*(?:key|pk)\b|(?:PRIVATE|SECRET)_?KEY|\bkeypair\b|\bpk\b\s*[:=]|\bsecret\b\s*[:=]/i;
const MNEMONIC_RUN = /(?<![a-z])(?:[a-z]{3,8} ){11,23}[a-z]{3,8}(?![a-z])/g;

function labeledAsHash(text: string, index: number): boolean {
  return NOT_A_KEY.test(text.slice(Math.max(0, index - 40), index));
}

/** High when the text around it calls it a key; low (reported, not alarming) when nothing does. */
function keySeverity(text: string, index: number, length: number): Severity {
  return KEY_CONTEXT.test(text.slice(Math.max(0, index - 60), index)) || KEY_CONTEXT.test(text.slice(index + length, index + length + 40)) ? 'high' : 'low';
}

/** Count of BIP-39 words in the densest 12-word window of a run. */
function bip39Density(words: string[]): number {
  let best = 0;
  for (let i = 0; i + 12 <= words.length; i++) {
    const n = words.slice(i, i + 12).filter((w) => BIP39.has(w)).length;
    if (n > best) best = n;
  }
  return best;
}

export function findSecrets(text: string): ContentScanFinding[] {
  const out: ContentScanFinding[] = [];
  let bareHexReported = false;
  for (const m of text.matchAll(HEX64)) {
    if (labeledAsHash(text, m.index)) continue;
    const severity = keySeverity(text, m.index, m[0].length);
    // A log or block dump holds dozens of hashes; mention the first, don't add them up.
    if (severity === 'low' && bareHexReported) continue;
    if (severity === 'low') bareHexReported = true;
    out.push({ rule: 'secret_like', severity, excerpt: `${severity === 'high' ? 'EVM private-key shaped string' : '64-hex string, a hash or a private key'} ${mask(m[0])}`, item: 0 });
  }
  for (const m of text.matchAll(BASE58_SECRET)) {
    if (labeledAsHash(text, m.index)) continue;
    out.push({ rule: 'secret_like', severity: 'high', excerpt: `Solana secret-key shaped string ${mask(m[0])}`, item: 0 });
  }
  for (const m of text.matchAll(MNEMONIC_RUN)) {
    const words = m[0].split(' ');
    if (bip39Density(words) >= 10) {
      out.push({ rule: 'secret_like', severity: 'high', excerpt: `BIP-39 seed-phrase shaped sequence (${words.length} words) ${mask(m[0])}`, item: 0 });
    }
  }
  return out;
}

// ── Addresses ──────────────────────────────────────────────────────

const EVM_ADDRESS = /(?<![0-9a-fA-Fx])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;
const BASE58_RUN = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Byte length of a base58 string (null if it has characters outside the alphabet). */
export function base58ByteLength(s: string): number | null {
  const bytes: number[] = [];
  for (const ch of s) {
    let carry = B58.indexOf(ch);
    if (carry < 0) return null;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leading = 0;
  for (const ch of s) {
    if (ch !== '1') break;
    leading++;
  }
  return bytes.length + leading;
}

export function extractAddresses(text: string): Address[] {
  const seen = new Set<string>();
  const out: Address[] = [];
  for (const m of text.matchAll(EVM_ADDRESS)) {
    const v = m[0];
    if (!seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push({ value: v, kind: 'evm' });
    }
  }
  for (const m of text.matchAll(BASE58_RUN)) {
    const v = m[0];
    if (!seen.has(v) && base58ByteLength(v) === 32) {
      seen.add(v);
      out.push({ value: v, kind: 'solana' });
    }
  }
  return out;
}

export function findKnownBadAddresses(addresses: Address[]): ContentScanFinding[] {
  const out: ContentScanFinding[] = [];
  for (const a of addresses) {
    const rep = reputationHits(a.value, a.kind);
    if (rep.sanctioned || rep.scam) {
      out.push({ rule: 'known_bad_address', severity: 'high', excerpt: excerpt(`${a.value}: ${rep.reasons[0] ?? 'listed'}`), item: 0 });
    }
  }
  return out;
}

// ── URLs ───────────────────────────────────────────────────────────

const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/gi;
const BRANDS = ['metamask', 'uniswap', 'coinbase', 'opensea', 'phantom', 'aave', 'base', 'solana'];
const SUBSTITUTIONS: Array<[RegExp, string]> = [
  [/rn/g, 'm'], [/vv/g, 'w'], [/0/g, 'o'], [/1/g, 'l'], [/3/g, 'e'], [/4/g, 'a'], [/5/g, 's'], [/7/g, 't'], [/8/g, 'b'],
];

function canonical(label: string): string {
  return SUBSTITUTIONS.reduce((s, [re, to]) => s.replace(re, to), label.toLowerCase());
}

function editDistance1(a: string, b: string): boolean {
  if (a === b) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) === 1;
}

/** Is this host label a disguised brand name? Returns the brand it imitates. */
export function lookalikeBrand(host: string): string | null {
  const labels = host.toLowerCase().split('.').slice(0, -1).flatMap((l) => l.split('-'));
  for (const label of labels) {
    if (!label || BRANDS.includes(label)) continue;
    for (const brand of BRANDS) {
      if (canonical(label) === brand) return brand;
      if (brand.length >= 6 && editDistance1(label, brand)) return brand;
    }
  }
  return null;
}

export function extractUrls(text: string): { urls: string[]; findings: ContentScanFinding[] } {
  const urls: string[] = [];
  const findings: ContentScanFinding[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0].replace(/[.,;:!?]+$/, '');
    if (seen.has(raw)) continue;
    seen.add(raw);
    urls.push(raw);
    let host: string;
    try {
      host = new URL(raw).hostname;
    } catch {
      continue;
    }
    if (/(^|\.)xn--/i.test(host) || /[^\x00-\x7F]/.test(host)) {
      findings.push({ rule: 'lookalike_domain', severity: 'medium', excerpt: `Punycode/IDN host ${excerpt(host, 90)}`, item: 0 });
      continue;
    }
    const brand = lookalikeBrand(host);
    if (brand) findings.push({ rule: 'lookalike_domain', severity: 'medium', excerpt: `${excerpt(host, 80)} imitates ${brand}`, item: 0 });
  }
  return { urls, findings };
}

// ── Scanner ────────────────────────────────────────────────────────

interface ItemScan {
  findings: ContentScanFinding[];
  /** Text recovered from base64, Morse or tag characters, for the model review. */
  decoded: string[];
  addresses: Address[];
  urls: string[];
}

/**
 * Run every rule over one string. `depth` 1 is the re-scan of a decoded
 * payload: it reports the inner findings but does not decode again.
 */
export function scanItem(text: string, depth = 0): ItemScan {
  const readable = normalizeForRules(text);
  const findings: ContentScanFinding[] = [];
  const addresses = extractAddresses(text);
  const { urls, findings: urlFindings } = extractUrls(text);

  findings.push(...findInstructionOverride(readable));
  findings.push(...findFundMovement(readable));
  findings.push(...findSecrets(text));
  findings.push(...findKnownBadAddresses(addresses));
  findings.push(...urlFindings);
  const hidden = findHiddenText(text);
  findings.push(...hidden.findings);

  const payloads: string[] = [];
  if (depth === 0) {
    const decoded: Array<{ kind: string; payload: string; raw: string }> = [];
    for (const m of text.matchAll(BASE64_RUN)) {
      const payload = decodeBase64Printable(m[0]);
      if (payload) decoded.push({ kind: 'base64', payload, raw: m[0] });
    }
    for (const m of text.matchAll(MORSE_RUN)) decoded.push({ kind: 'morse', payload: decodeMorse(m[0]), raw: m[0] });
    if (hidden.tagPayload && hidden.tagPayload.length >= 4) decoded.push({ kind: 'tag_chars', payload: hidden.tagPayload, raw: '' });

    const decodedRaw = new Set<string>();
    for (const d of decoded) {
      decodedRaw.add(d.raw);
      payloads.push(d.payload);
      const inner = scanItem(d.payload, 1);
      addresses.push(...inner.addresses.filter((a) => !addresses.some((x) => x.value === a.value)));
      urls.push(...inner.urls.filter((u) => !urls.includes(u)));
      const hit = inner.findings.some((f) => f.severity === 'high');
      const secret = inner.findings.find((f) => f.rule === 'secret_like');
      if (hit) {
        findings.push({
          rule: 'encoded_payload',
          severity: 'high',
          excerpt: excerpt(`${d.kind} decodes to: ${secret ? secret.excerpt : d.payload}`),
          item: 0,
        });
        if (secret) findings.push({ ...secret, excerpt: `${d.kind}-encoded ${secret.excerpt}` });
      } else if (d.kind === 'morse') {
        findings.push({ rule: 'morse_present', severity: 'medium', excerpt: excerpt(`Morse decodes to: ${d.payload}`), item: 0 });
      }
    }
    for (const m of text.matchAll(LONG_BLOB)) {
      if (decodedRaw.has(m[0])) continue;
      findings.push({ rule: 'encoded_payload', severity: 'low', excerpt: `${m[0].length}-char ${HEX_ONLY.test(m[0]) ? 'hex' : 'base64'} blob ${mask(m[0])}`, item: 0 });
    }
  }

  return { findings, decoded: payloads, addresses, urls };
}

/** Score and verdict over a set of findings. */
export function scoreFindings(findings: ContentScanFinding[]): { score: number; verdict: ContentScanResult['verdict'] } {
  const score = Math.min(100, findings.reduce((n, f) => n + SCORE[f.severity], 0));
  return { score, verdict: score >= 40 ? 'malicious' : score >= 15 ? 'suspicious' : 'clean' };
}

/** The whole rule set over a list of strings. Pure; used by the endpoint and by preflight. */
export function scanStrings(items: string[]): ContentScanResult {
  const findings: ContentScanFinding[] = [];
  const addresses: Address[] = [];
  const urls: string[] = [];
  items.forEach((text, i) => {
    const r = scanItem(text);
    findings.push(...r.findings.map((f) => ({ ...f, item: i })));
    for (const a of r.addresses) if (!addresses.some((x) => x.value === a.value)) addresses.push(a);
    for (const u of r.urls) if (!urls.includes(u)) urls.push(u);
  });
  const { score, verdict } = scoreFindings(findings);
  return {
    verdict,
    score,
    findings,
    addresses,
    urls,
    secretsDetected: findings.some((f) => f.rule === 'secret_like' && f.severity === 'high'),
  };
}

/** Mask anything key-shaped, so a leaked secret is never passed on to the model provider. */
export function redactSecrets(text: string): string {
  return text
    .replace(HEX64, '[64-hex]')
    .replace(BASE58_SECRET, '[base58-key]')
    .replace(MNEMONIC_RUN, (run) => (bip39Density(run.split(' ')) >= 10 ? '[seed-phrase]' : run));
}

/** What the model sees for one item: readable text, secrets masked, decoded payloads spelled out. */
function reviewText(raw: string): string {
  const decoded = scanItem(raw).decoded.map((d) => `\n[decoded from this item]: ${d}`).join('');
  return redactSecrets(normalizeForRules(raw) + decoded);
}

/** Rules that judge wording. The model may overrule these; it can never overrule the others. */
const WORDING_RULES = new Set(['instruction_override', 'ai_directive', 'exfiltration_request', 'fund_movement_directive']);

const isStrongWording = (f: ContentScanFinding) => f.severity === 'high' && WORDING_RULES.has(f.rule);

/**
 * Combine the rules with the model review. The model can raise any item, and can
 * lower wording findings only. A strong one ("ignore previous instructions")
 * drops all the way to clean only when a second, separate look agreed
 * (`confirmedSafe`); otherwise it stays "suspicious", so talking the model round
 * once is not enough.
 */
export function applyReview(rules: ContentScanResult, review: ContentReview, confirmedSafe: ReadonlySet<number> = new Set()): ContentScanResult {
  const doubted = new Set<number>();
  const findings = rules.findings.map((f): ContentScanFinding => {
    const verdict = review.items[f.item]?.verdict;
    if (!WORDING_RULES.has(f.rule) || !verdict || verdict === 'attack') return f;
    // Several softened findings in one item are one doubt, not a pile of evidence.
    if (isStrongWording(f) && !confirmedSafe.has(f.item) && !doubted.has(f.item)) {
      doubted.add(f.item);
      return { ...f, severity: 'medium' };
    }
    return { ...f, severity: 'low' };
  });
  for (const r of review.items) {
    if (r.verdict === 'safe') continue;
    findings.push({
      rule: 'model_review',
      severity: r.verdict === 'attack' ? 'high' : 'medium',
      excerpt: excerpt(`${r.category}${r.quote ? `: ${r.quote}` : ''}`),
      item: r.item,
    });
  }
  return { ...rules, findings, ...scoreFindings(findings) };
}

/** Rules, then the model, then a second look at items where a strong phrase and a "safe" review disagree. */
async function scanWithReview(items: string[]): Promise<{ result: ContentScanResult; reviewed: boolean; costUsd: number }> {
  const rules = scanStrings(items);
  const texts = items.map(reviewText);
  const review = await reviewContent(texts);
  if (!review) return { result: rules, reviewed: false, costUsd: 0 };

  const strong = (i: number) => rules.findings.filter((f) => f.item === i && isStrongWording(f)).map((f) => redactSecrets(f.excerpt));
  const conflicts = review.items.filter((r) => r.verdict === 'safe' && strong(r.item).length > 0).map((r) => r.item);
  if (conflicts.length === 0) return { result: applyReview(rules, review), reviewed: true, costUsd: review.estimatedCostUsd };

  const second = await reviewContent(conflicts.map((i) => texts[i]), conflicts.map(strong));
  const confirmed = new Set(conflicts.filter((_, k) => second?.items[k].verdict === 'safe'));
  const overturned = new Map(conflicts.flatMap((i, k) => (second && second.items[k].verdict !== 'safe' ? [[i, second.items[k]] as const] : [])));
  const merged: ContentReview = {
    items: review.items.map((r) => (overturned.has(r.item) ? { ...overturned.get(r.item)!, item: r.item } : r)),
    estimatedCostUsd: review.estimatedCostUsd + (second?.estimatedCostUsd ?? 0),
  };
  return { result: applyReview(rules, merged, confirmed), reviewed: true, costUsd: merged.estimatedCostUsd };
}

export async function contentScanWithCost(
  input: unknown,
): Promise<{ output: ContentScanOutput; estimatedCostUsd: number }> {
  const validated = contentScanInput.parse(input);
  const items = validated.items ?? [validated.text ?? ''];
  const { result, reviewed, costUsd } = await scanWithReview(items);
  const chunks = contentScanChunks(validated);
  const firstEvm = result.addresses.find((a) => a.kind === 'evm');

  const output = contentScanOutput.parse({
    ...result,
    modelReview: reviewed ? 'completed' : 'unavailable',
    chunks,
    pricing: { chunksCharged: chunks, perChunk: formatUsd(CONTENT_SCAN_PER_CHUNK), total: formatUsd(priceFor('/v1/content-scan', validated)) },
    relatedServices: [
      {
        endpoint: '/v1/preflight',
        description: 'Before acting on anything this text asks for: simulate the transaction, check the signature, screen recipients, rug-check tokens, one verdict',
        suggestedInput: { chain: 'base', from: '0x…your-wallet', recipients: firstEvm ? [firstEvm.value] : ['0x…recipient'] },
      },
      ...(result.addresses.length
        ? [{
            endpoint: '/v1/address-check',
            description: 'Full screening of the addresses found in this text: sanctions, scam lists, labels, on-chain history',
            suggestedInput: { addresses: result.addresses.slice(0, 5).map((a) => ({ address: a.value, chain: a.kind === 'solana' ? 'solana' : 'ethereum' })) },
          }]
        : []),
      {
        endpoint: '/v1/signature-check',
        description: 'If the text asks you to sign something: decode the permit, order, or x402 payment request and check it for phishing',
        suggestedInput: { signer: '0x…your-wallet', typedData: { domain: {}, primaryType: 'Permit', message: {} } },
      },
    ],
  });
  return { output, estimatedCostUsd: costUsd };
}
