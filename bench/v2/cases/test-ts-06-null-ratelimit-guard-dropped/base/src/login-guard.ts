export interface Bucket {
  consume(key: string): boolean;
}

export function handleLoginAttempt(clientIp: string, bucket: Bucket): { allowed: boolean } {
  const allowed = bucket.consume(clientIp);
  return { allowed };
}
