import { createHmac, timingSafeEqual } from 'node:crypto';

const TOLERANCE_SECONDS = 300;

export function sign(secret: string, timestamp: number, rawBody: string | Buffer) {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

export function verify(secret: string, header: string, rawBody: Buffer, now = Date.now() / 1000) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(header);
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (Math.abs(now - timestamp) > TOLERANCE_SECONDS) return false;
  return timingSafeEqual(Buffer.from(match[2], 'hex'), Buffer.from(sign(secret, timestamp, rawBody), 'hex'));
}
