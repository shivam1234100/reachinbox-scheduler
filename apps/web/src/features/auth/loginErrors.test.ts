import { LOGIN_ERRORS } from '@reachinbox/shared';
import { describe, expect, it } from 'vitest';
import { LOGIN_ERROR_MESSAGES, parseLoginError } from './loginErrors';

describe('parseLoginError', () => {
  it('accepts every code the API can send', () => {
    for (const code of LOGIN_ERRORS) expect(parseLoginError(code)).toBe(code);
  });

  it('ignores unknown or missing values', () => {
    expect(parseLoginError('<script>')).toBeNull();
    expect(parseLoginError('')).toBeNull();
    expect(parseLoginError(null)).toBeNull();
  });

  it('has a message for every code', () => {
    for (const code of LOGIN_ERRORS) expect(LOGIN_ERROR_MESSAGES[code]).toBeTruthy();
  });
});
