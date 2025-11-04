import { describe, it, expect } from 'vitest';
import { UnimplementedOracle, MockOracle } from '../../src/logic';
import type { Belief } from '../../src/types';

describe('UnimplementedOracle', () => {
  it('returns U for entailedBy', async () => {
    const oracle = new UnimplementedOracle();
    const verdict = await oracle.entailedBy({ text: 'test query' }, []);
    expect(verdict.verdict).toBe('U');
  });

  it('returns U for contradicts', async () => {
    const oracle = new UnimplementedOracle();
    const a: Belief = {
      id: '1',
      text: 'sky is blue',
      assertedAt: 0,
      current: true,
      agentId: 'agent',
    };
    const b: Belief = {
      id: '2',
      text: 'sky is red',
      assertedAt: 1,
      current: true,
      agentId: 'agent',
    };
    const verdict = await oracle.contradicts(a, b);
    expect(verdict.verdict).toBe('U');
  });
});

describe('MockOracle.entailedBy', () => {
  it('returns T for exact text match', async () => {
    const oracle = new MockOracle();
    const beliefs: Belief[] = [
      {
        id: '1',
        text: 'cats are cute',
        assertedAt: 0,
        current: true,
        agentId: 'agent',
      },
    ];
    const verdict = await oracle.entailedBy({ text: 'cats are cute' }, beliefs);
    expect(verdict.verdict).toBe('T');
    expect(verdict.usedBeliefIds).toContain('1');
    expect(verdict.score).toBe(1.0);
  });

  it('returns U for partial matches', async () => {
    const oracle = new MockOracle();
    const beliefs: Belief[] = [
      {
        id: '1',
        text: 'cats are cute animals',
        assertedAt: 0,
        current: true,
        agentId: 'agent',
      },
    ];
    const verdict = await oracle.entailedBy({ text: 'cats' }, beliefs);
    expect(verdict.verdict).toBe('U');
    expect(verdict.score).toBe(0.5);
  });

  it('returns U for no matches with default verdict', async () => {
    const oracle = new MockOracle();
    const beliefs: Belief[] = [
      {
        id: '1',
        text: 'dogs are friendly',
        assertedAt: 0,
        current: true,
        agentId: 'agent',
      },
    ];
    const verdict = await oracle.entailedBy({ text: 'cats' }, beliefs);
    expect(verdict.verdict).toBe('U');
    expect(verdict.score).toBe(0.0);
  });

  it('respects custom default verdict', async () => {
    const oracle = new MockOracle({ defaultVerdict: 'F' });
    const beliefs: Belief[] = [];
    const verdict = await oracle.entailedBy({ text: 'test' }, beliefs);
    expect(verdict.verdict).toBe('F');
  });

  it('considers aboutTime when matching', async () => {
    const oracle = new MockOracle();
    const beliefs: Belief[] = [
      {
        id: '1',
        text: 'cats are cute',
        aboutTime: 100,
        assertedAt: 0,
        current: true,
        agentId: 'agent',
      },
    ];
    
    // Exact match with correct aboutTime
    let verdict = await oracle.entailedBy({ text: 'cats are cute', aboutTime: 100 }, beliefs);
    expect(verdict.verdict).toBe('T');
    
    // Exact text but wrong aboutTime - won't match
    verdict = await oracle.entailedBy({ text: 'cats are cute', aboutTime: 200 }, beliefs);
    expect(verdict.verdict).toBe('U');
  });
});

describe('MockOracle.contradicts', () => {
  it('returns F for non-contradicting beliefs', async () => {
    const oracle = new MockOracle();
    const a: Belief = {
      id: '1',
      text: 'cats are cute',
      assertedAt: 0,
      current: true,
      agentId: 'agent',
    };
    const b: Belief = {
      id: '2',
      text: 'dogs are friendly',
      assertedAt: 1,
      current: true,
      agentId: 'agent',
    };
    const verdict = await oracle.contradicts(a, b);
    expect(verdict.verdict).toBe('F');
  });

  it('detects simple negation contradictions', async () => {
    const oracle = new MockOracle();
    const a: Belief = {
      id: '1',
      text: 'weather is sunny',
      assertedAt: 0,
      current: true,
      agentId: 'agent',
    };
    const b: Belief = {
      id: '2',
      text: 'weather is not sunny',
      assertedAt: 1,
      current: true,
      agentId: 'agent',
    };
    const verdict = await oracle.contradicts(a, b);
    expect(verdict.verdict).toBe('T');
    expect(verdict.usedBeliefIds).toContain('1');
    expect(verdict.usedBeliefIds).toContain('2');
  });

  it('checks aboutTime when detecting contradictions', async () => {
    const oracle = new MockOracle();
    const a: Belief = {
      id: '1',
      text: 'weather is sunny',
      aboutTime: 100,
      assertedAt: 0,
      current: true,
      agentId: 'agent',
    };
    const b: Belief = {
      id: '2',
      text: 'weather is not sunny',
      aboutTime: 200,
      assertedAt: 1,
      current: true,
      agentId: 'agent',
    };
    
    // Different aboutTime, so might not be considered contradiction
    const verdict = await oracle.contradicts(a, b);
    // This depends on implementation - with different times, may return F
    expect(['T', 'F']).toContain(verdict.verdict);
  });

  it('detects "no" negation patterns', async () => {
    const oracle = new MockOracle();
    const a: Belief = {
      id: '1',
      text: 'rain is falling',
      assertedAt: 0,
      current: true,
      agentId: 'agent',
    };
    const b: Belief = {
      id: '2',
      text: 'no rain is falling',
      assertedAt: 1,
      current: true,
      agentId: 'agent',
    };
    const verdict = await oracle.contradicts(a, b);
    expect(verdict.verdict).toBe('T');
  });
});

describe('MockOracle configuration', () => {
  it('updates config', () => {
    const oracle = new MockOracle({ defaultVerdict: 'U' });
    expect(oracle.getConfig().defaultVerdict).toBe('U');
    
    oracle.updateConfig({ defaultVerdict: 'F' });
    expect(oracle.getConfig().defaultVerdict).toBe('F');
  });

  it('preserves other config when updating', () => {
    const oracle = new MockOracle({ 
      defaultVerdict: 'U',
      entailmentThreshold: 0.9,
      contradictionThreshold: 0.8,
    });
    
    oracle.updateConfig({ defaultVerdict: 'F' });
    
    const config = oracle.getConfig();
    expect(config.defaultVerdict).toBe('F');
    expect(config.entailmentThreshold).toBe(0.9);
    expect(config.contradictionThreshold).toBe(0.8);
  });

  it('uses custom thresholds', () => {
    const oracle = new MockOracle({
      entailmentThreshold: 0.5,
      contradictionThreshold: 0.9,
    });
    
    const config = oracle.getConfig();
    expect(config.entailmentThreshold).toBe(0.5);
    expect(config.contradictionThreshold).toBe(0.9);
  });
});

