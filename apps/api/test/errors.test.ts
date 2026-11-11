import { describe, expect, it } from 'vitest';
import { AppError, describeError, toErrorBody } from '../src/lib/errors.js';

describe('describeError', () => {
  it('unwraps the AggregateError Node raises for a refused connection', () => {
    const inner = Object.assign(new Error('connect ECONNREFUSED ::1:5432'), {
      code: 'ECONNREFUSED',
    });
    const aggregate = Object.assign(new AggregateError([inner]), { code: 'ECONNREFUSED' });
    expect(aggregate.message).toBe('');
    expect(describeError(aggregate)).toBe('connect ECONNREFUSED ::1:5432');
  });

  it('falls back to the error code, then the name, when the message is empty', () => {
    expect(describeError(Object.assign(new Error(''), { code: 'ETIMEDOUT' }))).toBe('ETIMEDOUT');
    expect(describeError(new TypeError(''))).toBe('TypeError');
  });

  it('prefixes the code when the message does not mention it', () => {
    expect(describeError(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))).toBe(
      'ECONNRESET: socket hang up',
    );
  });

  it("shows the database's reason for a failed drizzle query, not the SQL and parameters", () => {
    const pgError = Object.assign(
      new Error('duplicate key value violates unique constraint "senders_email_unique"'),
      { code: '23505' },
    );
    const wrapped = new Error('Failed query: insert into "senders" ... params: a,b,secret-value', {
      cause: pgError,
    });
    const text = describeError(wrapped);
    expect(text).toContain('senders_email_unique');
    expect(text).not.toContain('secret-value');
    expect(text).not.toContain('insert into');
  });

  it('stringifies non-errors', () => {
    expect(describeError('boom')).toBe('boom');
  });
});

describe('toErrorBody', () => {
  it('uses the documented error shape and omits absent details', () => {
    expect(toErrorBody('NOT_FOUND', 'nope')).toEqual({
      error: { code: 'NOT_FOUND', message: 'nope' },
    });
    expect(toErrorBody('VALIDATION_ERROR', 'bad', [{ path: ['x'] }])).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'bad', details: [{ path: ['x'] }] },
    });
  });
});

describe('AppError', () => {
  it('carries status, code and details', () => {
    const err = new AppError(409, 'CONFLICT', 'already exists', { id: 1 });
    expect(err).toMatchObject({ status: 409, code: 'CONFLICT', details: { id: 1 } });
  });
});
