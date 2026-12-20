import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useDialogFocus } from './useDialogFocus';

afterEach(cleanup);

function Example() {
  const [open, setOpen] = useState(false);
  const ref = useDialogFocus(open, () => setOpen(false));
  return <><button onClick={() => setOpen(true)}>Open</button>{open && <div ref={ref} role="dialog" tabIndex={-1}>
    <button>First</button><button data-dialog-initial-focus onClick={() => setOpen(false)}>Close</button>
  </div>}</>;
}

it('contains keyboard focus, dismisses with Escape and restores the opener', () => {
  render(<Example />);
  const opener = screen.getByRole('button', { name: 'Open' });
  opener.focus();
  fireEvent.click(opener);
  const close = screen.getByRole('button', { name: 'Close' });
  const first = screen.getByRole('button', { name: 'First' });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: 'Tab' });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(close);
  opener.focus();
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
});
