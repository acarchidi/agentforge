import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { classifyError, errorMessage, TOOL_EXAMPLES } from '../../src/mcp/server.js';
import type { Request } from 'express';
import { mcpClientHash } from '../../src/analytics/clientId.js';
import { heavyUserLines } from '../../src/analytics/heavyUsers.js';
import { preflightInput } from '../../src/schemas/preflight.js';
import { contentScanInput } from '../../src/schemas/contentScan.js';
import { signatureCheckInput } from '../../src/schemas/signatureCheck.js';
import { addressCheckInput } from '../../src/schemas/addressCheck.js';
import { txSimulateInput } from '../../src/schemas/txSimulate.js';
import { mcpServer, CAPPED_TOOLS } from '../../src/mcp/server.js';

describe('MCP Server', () => {
  it('has correct server name and version', () => {
    const info = (mcpServer as any).server._serverInfo;
    expect(info.name).toBe('agentforge');
    expect(info.version).toBe('1.15.0');
  });

  it('registers all 29 tools (24 EVM + 4 Solana + feedback)', () => {
    const tools = Object.keys((mcpServer as any)._registeredTools);
    expect(tools).toHaveLength(29);
    expect(tools).toContain('content_scan');
    expect(tools).toContain('token_intel');
    expect(tools).toContain('token_research');
    expect(tools).toContain('contract_docs');
    expect(tools).toContain('contract_monitor');
    expect(tools).toContain('token_compare');
    expect(tools).toContain('tx_decode');
    expect(tools).toContain('approval_scan');
    expect(tools).toContain('gas_oracle');
    expect(tools).toContain('sentiment');
    expect(tools).toContain('summarize');
    expect(tools).toContain('translate');
    expect(tools).toContain('wallet_safety');
    expect(tools).toContain('registry_lookup');
    expect(tools).toContain('solana_program_lookup');
    expect(tools).toContain('solana_tx_explain');
    expect(tools).toContain('solana_tx_simulate');
    expect(tools).toContain('solana_token_risk_scan');
  });

  it('does not register duplicate tools', () => {
    const tools = Object.keys((mcpServer as any)._registeredTools);
    const unique = new Set(tools);
    expect(unique.size).toBe(tools.length);
  });

  it('each tool has a description', () => {
    const tools = (mcpServer as any)._registeredTools as Record<string, { description: string }>;
    for (const [name, tool] of Object.entries(tools)) {
      expect(tool.description, `${name} should have a description`).toBeTruthy();
      expect(typeof tool.description).toBe('string');
    }
  });

  it('caps every LLM-backed analysis tool but leaves free lookups unlimited', () => {
    expect(CAPPED_TOOLS.has('summarize')).toBe(true);
    expect(CAPPED_TOOLS.has('wallet_safety')).toBe(true);
    expect(CAPPED_TOOLS.has('solana_token_risk_scan')).toBe(true);
    expect(CAPPED_TOOLS.has('registry_lookup')).toBe(false);
    expect(CAPPED_TOOLS.has('solana_program_lookup')).toBe(false);
    expect(CAPPED_TOOLS.has('gas_oracle')).toBe(false);
    expect(CAPPED_TOOLS.has('pool_snapshot')).toBe(false);
    expect(CAPPED_TOOLS.size).toBe(24);
    expect(CAPPED_TOOLS.has('content_scan')).toBe(true);
  });

  it('reports Zod validation failures as validation errors with a readable message and an example', () => {
    const err = z.object({ text: z.string() }).safeParse({}).error;
    expect(classifyError(err)).toBe('validation');
    expect(errorMessage(err)).toMatch(/^text: /);
    expect(errorMessage(err)).not.toContain('[');
    expect(TOOL_EXAMPLES.preflight).toBeDefined();
    expect(TOOL_EXAMPLES.content_scan).toBeDefined();
  });

  it('gives examples that the tools really accept', () => {
    const schemas = { preflight: preflightInput, content_scan: contentScanInput, signature_check: signatureCheckInput, address_check: addressCheckInput, tx_simulate: txSimulateInput };
    for (const [tool, schema] of Object.entries(schemas)) {
      const parsed = schema.safeParse(TOOL_EXAMPLES[tool]);
      expect(parsed.success, `${tool}: ${parsed.success ? '' : parsed.error.message}`).toBe(true);
    }
  });

  it('keys the free cap on the network address, not on anything the caller can make up', () => {
    const req = (headers: Record<string, string>) => ({ headers, ip: '10.0.0.1' }) as unknown as Request;
    const base = mcpClientHash(req({ 'x-forwarded-for': '203.0.113.7' }));
    expect(mcpClientHash(req({ 'x-forwarded-for': '203.0.113.7', 'mcp-session-id': 'made-up', 'user-agent': 'other' }))).toBe(base);
    expect(mcpClientHash(req({ 'x-forwarded-for': '::ffff:203.0.113.7' }))).toBe(base);
    expect(mcpClientHash(req({ 'x-forwarded-for': '203.0.113.8' }))).not.toBe(base);
    const v6 = mcpClientHash(req({ 'x-forwarded-for': '2001:db8:1:2::1' }));
    expect(mcpClientHash(req({ 'x-forwarded-for': '2001:0db8:0001:0002:ffff:1:2:3' }))).toBe(v6);
    expect(mcpClientHash(req({ 'x-forwarded-for': '2001:db8:1:3::1' }))).not.toBe(v6);
  });

  it('reports clients that keep calling past the free cap', () => {
    const at = '2026-12-10T00:00:00.000Z';
    expect(heavyUserLines([{ client_hash: 'a', name: 'content_scan', hits: 3, last_seen: at }], '24h')).toEqual(['HEAVY_FREE_USERS none (last 24h)']);
    expect(heavyUserLines([{ client_hash: 'b', name: 'content_scan', hits: 1796, last_seen: at }], '24h')[0]).toMatch(/^HEAVY_FREE_USER b hit the content_scan cap 1796 times/);
  });
});
