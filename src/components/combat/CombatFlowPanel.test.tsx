import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CombatFlowPanel } from './CombatFlowPanel';
import { branchingCombatFixture } from '../../../server/combat/fixture';
import { flowState } from '../../../server/combat/flowFixture';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
describe('optional combat flow', () => {
  it('names the flow section and provides keyboard access to its diagram without moving toggle focus', () => {
    render(<CombatFlowPanel plan={flowState().combat_plan} />);
    expect(screen.getByRole('region', { name: 'Combat flow' })).toBeDefined();
    const toggle = screen.getByRole('button', { name: 'View combat flow' });
    toggle.focus();
    fireEvent.click(toggle);
    expect(document.activeElement).toBe(toggle);
    const controlled = document.getElementById(toggle.getAttribute('aria-controls') || '');
    expect(controlled?.contains(screen.getByRole('img'))).toBe(true);
    const diagram = screen.getByRole('region', { name: 'Combat flow diagram' });
    expect(diagram.tabIndex).toBe(0);
    diagram.focus();
    expect(document.activeElement).toBe(diagram);
  });
  it('distinguishes actions and conditions and exposes full numbered transitions without clipped arrow prose', () => {
    const plan = flowState().combat_plan;
    plan.rounds[0].primary.transitions[0].condition = 'Prisoner rescued after an unusually long but fully authored condition';
    render(<CombatFlowPanel plan={plan} />);
    fireEvent.click(screen.getByRole('button', { name: 'View combat flow' }));
    const svg = screen.getByRole('img');
    expect(svg.textContent).toContain('Captain: Dodge');
    expect(svg.querySelectorAll('tspan').length).toBeGreaterThan(0);
    expect(svg.querySelector('title')?.textContent).toContain(plan.rounds[0].primary.transitions[0].condition);
    expect(svg.querySelectorAll('text')[0].textContent).toBe('1');
    expect(svg.textContent).not.toContain('round_one');
    const item = screen.getByText(/Round 1: Default → Exit: End combat immediately/, { selector: 'li' });
    expect(item.textContent).toContain(plan.rounds[0].primary.transitions[0].condition);
    expect(screen.getByText('Numbered transition conditions')).toBeDefined();
  });
  it('shows the same v2 event semantics in the requested textual alternative without live controls', () => {
    render(<CombatFlowPanel plan={flowState().combat_plan} />);
    expect(screen.queryByRole('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View combat flow' }));
    const text = screen.getByText(/Initiation cost: Captain: Prepare Cut/, { selector: 'pre' }).textContent!;
    expect(text).toContain('Never erase resolved effects');
    expect(text).toContain('next actor turn');
    expect(text).toContain('1 action; on turn; priority 0');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
  it('keeps the diagram and expanded mechanics hidden until explicitly requested', () => {
    render(<CombatFlowPanel plan={branchingCombatFixture()} />);
    expect(screen.queryByRole('img')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'View combat flow' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('Combat flow');
    expect(screen.getByText('Text version and complete branch cards')).toBeDefined();
    expect(screen.getByText(/Captain unable to reach or act at the chain/, { selector: 'pre' }).textContent).toContain('Do not restart cancelled cutting.');
    fireEvent.click(screen.getByRole('button', { name: 'Hide combat flow' }));
    expect(screen.queryByRole('img')).toBeNull();
  });
  it('downloads the existing plan without fetching or opening the diagram', () => {
    const create = vi.fn(() => 'blob:combat'); const revoke = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<CombatFlowPanel plan={branchingCombatFixture()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download combat flow' }));
    expect(create).toHaveBeenCalledTimes(1); expect(click).toHaveBeenCalledTimes(1); expect(revoke).toHaveBeenCalledWith('blob:combat');
    expect(screen.queryByRole('img')).toBeNull();
  });
});
