import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Badge, severityTone, stateTone } from '../Badge';

describe('Badge', () => {
  it('renders the label text', () => {
    render(<Badge tone="success">已上线</Badge>);
    expect(screen.getByText('已上线')).toBeInTheDocument();
  });

  it('defaults to neutral tone', () => {
    render(<Badge>中性</Badge>);
    expect(screen.getByText('中性')).toBeInTheDocument();
  });
});

describe('stateTone', () => {
  it('maps each rule_state to the expected tone', () => {
    expect(stateTone('active')).toBe('success');
    expect(stateTone('testing')).toBe('info');
    expect(stateTone('draft')).toBe('warning');
    expect(stateTone('retired')).toBe('muted');
    expect(stateTone('unknown')).toBe('neutral');
  });
});

describe('severityTone', () => {
  it('maps each rule_severity to the expected tone', () => {
    expect(severityTone('block')).toBe('danger');
    expect(severityTone('warn')).toBe('warning');
    expect(severityTone('pass')).toBe('success');
    expect(severityTone('info')).toBe('info');
    expect(severityTone('unknown')).toBe('neutral');
  });
});
