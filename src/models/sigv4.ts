import { createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface SignInput {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  region: string;
  service: string;
  creds: AwsCredentials;
  now?: Date;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const hmac = (k: string | Buffer, s: string) => createHmac('sha256', k).update(s).digest();

/** RFC 3986 encoding, as SigV4 wants it (encodeURIComponent leaves !'()* alone). */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * AWS Signature Version 4: the request's headers plus x-amz-date, the session token and authorization. The path is
 * encoded once more for the canonical request, as every service but S3 expects (a Bedrock model id's `%3A` signs as `%253A`).
 */
export function sign(i: SignInput): Record<string, string> {
  const u = new URL(i.url);
  const amzDate = (i.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.headers)) headers[k.toLowerCase()] = v;
  headers['x-amz-date'] = amzDate;
  if (i.creds.sessionToken) headers['x-amz-security-token'] = i.creds.sessionToken;
  const all: Record<string, string> = { ...headers, host: u.host };
  const names = Object.keys(all).sort();
  const canonicalHeaders = names.map((n) => `${n}:${all[n]!.trim().replace(/\s+/g, ' ')}\n`).join('');
  const signed = names.join(';');
  const path = u.pathname.split('/').map(enc).join('/') || '/';
  const query = [...u.searchParams]
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .sort()
    .join('&');
  const canonical = [i.method, path, query, canonicalHeaders, signed, sha256(i.body)].join('\n');
  const scope = `${day}/${i.region}/${i.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  let key = hmac(`AWS4${i.creds.secretAccessKey}`, day);
  for (const part of [i.region, i.service, 'aws4_request']) key = hmac(key, part);
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${i.creds.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}

/** AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (and AWS_SESSION_TOKEN), else the AWS_PROFILE (or default) section of ~/.aws/credentials. */
export function awsCredentials(env: Env): AwsCredentials | null {
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    return {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
    };
  }
  const file = env.AWS_SHARED_CREDENTIALS_FILE ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), '.aws', 'credentials');
  if (!existsSync(file)) return null;
  const want = env.AWS_PROFILE || 'default';
  const vals: Record<string, string> = {};
  let section = '';
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      section = head[1]!.trim();
      continue;
    }
    const eq = line.indexOf('=');
    if (section === want && eq > 0) vals[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  if (!vals.aws_access_key_id || !vals.aws_secret_access_key) return null;
  return {
    accessKeyId: vals.aws_access_key_id,
    secretAccessKey: vals.aws_secret_access_key,
    ...(vals.aws_session_token ? { sessionToken: vals.aws_session_token } : {}),
  };
}
