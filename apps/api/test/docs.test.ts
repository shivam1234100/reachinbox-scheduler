import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { envSchema } from '../src/config/env.schema.js';

// Vitest runs from apps/api, so the repository root is two folders up.
const root = resolve(process.cwd(), '../..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

const readme = read('README.md');
const envExample = read('.env.example');
const variables = Object.keys(envSchema.shape);

describe('the README and .env.example describe every environment variable', () => {
  it.each(variables)('%s is in .env.example', (name) => {
    expect(envExample).toMatch(new RegExp(`^${name}=`, 'm'));
  });

  it.each(variables)('%s is in the README variable table', (name) => {
    expect(readme).toContain(`\`${name}\``);
  });

  it('.env.example has no variable the app does not know', () => {
    const listed = [...envExample.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]);
    expect(listed.filter((name) => !variables.includes(name!))).toEqual([]);
  });
});

describe('the README', () => {
  it('has the sections the assignment asks for, in order', () => {
    const headings = [...readme.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual([
      'Quick start',
      'Running the pieces separately',
      'Ethereal setup and environment variables',
      'Google OAuth and Slack app setup',
      'Architecture overview',
      'Features implemented',
      'Assumptions, shortcuts and trade-offs',
      'Testing',
    ]);
  });

  it('says the minimum delay, in the words the assignment uses', () => {
    expect(readme).toContain('Minimum 2 seconds between sends per sender (configurable)');
  });

  it('explains scheduling, persistence on restart and rate limiting, and has the worked example', () => {
    for (const heading of [
      '### How scheduling works',
      '### How persistence on restart is handled',
      '### How rate limiting and concurrency are implemented',
      '#### Worked example: 1,000 emails at once',
    ]) {
      expect(readme).toContain(heading);
    }
  });

  it('has the demo video line at the top, and no leftover placeholders for unfinished phases', () => {
    expect(readme.split('\n').slice(0, 4).join('\n')).toMatch(/Demo video( link)?:/i);
    expect(readme).not.toMatch(/_Phase \d/);
    expect(readme).not.toMatch(/this readme is a skeleton/i);
  });
});

describe('nothing in the documentation or samples looks like a secret or an attribution', () => {
  const files = [
    'README.md',
    '.env.example',
    'design/tokens.md',
    'samples/leads-messy.txt',
    'samples/leads-20.csv',
  ];

  it.each(files)('%s has no AI attribution', (file) => {
    expect(read(file)).not.toMatch(/co-authored|generated with|anthropic|claude/i);
  });

  it.each(files)('%s has no token-shaped secrets', (file) => {
    expect(read(file)).not.toMatch(
      /xox[abp]-[0-9A-Za-z-]{10,}|GOCSPX-|AIza[0-9A-Za-z_-]{20,}|-----BEGIN/,
    );
  });

  it('.env.example has no real values for the secrets', () => {
    for (const name of [
      'SESSION_SECRET',
      'ENCRYPTION_KEY',
      'GOOGLE_CLIENT_SECRET',
      'SLACK_CLIENT_SECRET',
    ]) {
      expect(envExample).toMatch(new RegExp(`^${name}=\\s*(#.*)?$`, 'm'));
    }
  });
});
