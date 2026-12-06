// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const status = vi.fn();
const setup = vi.fn();
const login = vi.fn();
vi.mock('../src/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/api')>();
  return { ...actual, api: { ...actual.api, authStatus: (...a: unknown[]) => status(...a), setup: (...a: unknown[]) => setup(...a), login: (...a: unknown[]) => login(...a) } };
});
import Login from '../src/components/Login';

beforeEach(() => {
  status.mockReset();
  setup.mockReset().mockResolvedValue({ ok: true });
  login.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe('Login (normal sign-in)', () => {
  it('has no setup-token field and signs in with the password only', async () => {
    status.mockResolvedValue({ setupRequired: false });
    const onAuthed = vi.fn();
    render(<Login onAuthed={onAuthed} />);
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(screen.queryByPlaceholderText('Setup token')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'secret pass' } });
    fireEvent.submit(screen.getByPlaceholderText('Password').closest('form')!);
    await waitFor(() => expect(onAuthed).toHaveBeenCalled());
    expect(login).toHaveBeenCalledWith('secret pass');
    expect(setup).not.toHaveBeenCalled();
  });
  it('shows the server error message on a wrong password', async () => {
    status.mockResolvedValue({ setupRequired: false });
    login.mockRejectedValue(new Error('Invalid password'));
    render(<Login onAuthed={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'nope' } });
    fireEvent.submit(screen.getByPlaceholderText('Password').closest('form')!);
    expect(await screen.findByText('Invalid password')).toBeTruthy();
  });
});

describe('Login (first-run setup)', () => {
  async function setupForm() {
    status.mockResolvedValue({ setupRequired: true });
    const onAuthed = vi.fn();
    render(<Login onAuthed={onAuthed} />);
    const token = await screen.findByPlaceholderText('Setup token');
    const pw = screen.getByPlaceholderText(/New password/);
    const confirm = screen.getAllByDisplayValue('').find((el) => (el as HTMLInputElement).type === 'password' && el !== pw)!;
    return { onAuthed, token, pw, confirm, form: pw.closest('form')! };
  }
  it('asks for the one-time token and the new password, then calls setup(token, password)', async () => {
    const { onAuthed, token, pw, confirm, form } = await setupForm();
    fireEvent.change(token, { target: { value: '  tok-123  ' } });
    fireEvent.change(pw, { target: { value: 'long enough pw' } });
    fireEvent.change(confirm, { target: { value: 'long enough pw' } });
    fireEvent.submit(form);
    await waitFor(() => expect(onAuthed).toHaveBeenCalled());
    expect(setup).toHaveBeenCalledWith('tok-123', 'long enough pw');
    expect(login).not.toHaveBeenCalled();
  });
  it('rejects short or mismatched passwords before calling the server', async () => {
    const { token, pw, confirm, form } = await setupForm();
    fireEvent.change(token, { target: { value: 't' } });
    fireEvent.change(pw, { target: { value: 'short' } });
    fireEvent.change(confirm, { target: { value: 'short' } });
    fireEvent.submit(form);
    expect(await screen.findByText('Password must be at least 8 characters')).toBeTruthy();
    fireEvent.change(pw, { target: { value: 'long enough pw' } });
    fireEvent.change(confirm, { target: { value: 'different one' } });
    fireEvent.submit(form);
    expect(await screen.findByText('Passwords do not match')).toBeTruthy();
    expect(setup).not.toHaveBeenCalled();
  });
  it('shows an invalid-token error from the server', async () => {
    setup.mockRejectedValue(new Error('Invalid setup token'));
    const { token, pw, confirm, form } = await setupForm();
    fireEvent.change(token, { target: { value: 'bad' } });
    fireEvent.change(pw, { target: { value: 'long enough pw' } });
    fireEvent.change(confirm, { target: { value: 'long enough pw' } });
    fireEvent.submit(form);
    expect(await screen.findByText('Invalid setup token')).toBeTruthy();
  });
});
