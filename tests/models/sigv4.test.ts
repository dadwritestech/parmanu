import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { awsCredentials, sign } from '../../src/models/sigv4';

const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const now = new Date('2015-08-30T12:36:00Z');

describe('sign', () => {
  test("AWS's get-vanilla test vector", () => {
    const h = sign({ method: 'GET', url: 'https://example.amazonaws.com/', headers: {}, body: '', region: 'us-east-1', service: 'service', creds, now });
    expect(h).toEqual({
      'x-amz-date': '20150830T123600Z',
      authorization:
        'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    });
  });

  test('signs the content type and session token; the path is encoded twice for the signature only', () => {
    const url = 'https://bedrock-runtime.us-east-1.amazonaws.com/model/anthropic.claude-v2%3A1/invoke';
    const a = sign({ method: 'POST', url, headers: { 'Content-Type': 'application/json' }, body: '{}', region: 'us-east-1', service: 'bedrock', creds: { ...creds, sessionToken: 'tok' }, now });
    expect(a['x-amz-security-token']).toBe('tok');
    expect(a['content-type']).toBe('application/json');
    expect(a.authorization).toContain('SignedHeaders=content-type;host;x-amz-date;x-amz-security-token, Signature=');
    const once = sign({ method: 'POST', url: url.replace('%3A', ':'), headers: {}, body: '{}', region: 'us-east-1', service: 'bedrock', creds, now });
    const twice = sign({ method: 'POST', url, headers: {}, body: '{}', region: 'us-east-1', service: 'bedrock', creds, now });
    expect(once.authorization).not.toBe(twice.authorization);
  });
});

describe('awsCredentials', () => {
  const file = (text: string) => {
    const p = join(mkdtempSync(join(tmpdir(), 'parmanu-aws-')), 'credentials');
    writeFileSync(p, text);
    return p;
  };

  test('the environment first, then the profile in the credentials file', () => {
    expect(awsCredentials({ AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 's', AWS_SESSION_TOKEN: 't' })).toEqual({ accessKeyId: 'a', secretAccessKey: 's', sessionToken: 't' });
    const p = file('[default]\naws_access_key_id = d\naws_secret_access_key = ds\n\n[work]\r\naws_access_key_id=w\r\naws_secret_access_key=ws\r\naws_session_token=wt\r\n');
    expect(awsCredentials({ AWS_SHARED_CREDENTIALS_FILE: p })).toEqual({ accessKeyId: 'd', secretAccessKey: 'ds' });
    expect(awsCredentials({ AWS_SHARED_CREDENTIALS_FILE: p, AWS_PROFILE: 'work' })).toEqual({ accessKeyId: 'w', secretAccessKey: 'ws', sessionToken: 'wt' });
    expect(awsCredentials({ AWS_SHARED_CREDENTIALS_FILE: p, AWS_PROFILE: 'none' })).toBeNull();
    expect(awsCredentials({ AWS_SHARED_CREDENTIALS_FILE: join(tmpdir(), 'parmanu-no-such-file') })).toBeNull();
  });
});
