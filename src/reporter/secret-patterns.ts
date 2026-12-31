// Shared credential pattern definitions used by both local report redaction
// (`src/reporter/redact.ts`) and semantic egress redaction
// (`src/semantic/redact-egress.ts`) to keep credential classes in parity.

export function normSecretKeyName(name: string): string {
  const last = name.split(".").pop() ?? name;
  return last
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replaceAll("-", "_");
}

// Matches whole final snake_case key segments.
// Includes cookie, session, client_key, set_cookie, and proxy_authorization.
// Matches auth, x_auth, authorization, auth_token, authtoken while never
// matching author, author_name, authority, token_type, password_label, etc.
export const STRONG_KEY_NAME_RE =
  /(?:^|_)(?:secret|token|password|passwd|pwd|passphrase|credentials?|auth(?:orization|_?token)?|proxy_authorization|cookie|set_cookie|session(?:_?id)?|api_?key|access_key|secret_key|private_key|private_key_id|signing_key|encryption_key|master_key|client_secret|client_key|account_key|shared_access_key|shared_access_signature)$/;

export const WEAK_KEY_NAME_RE = /(?:^|_)key$/;

export function classifySecretKeyName(name: string): "strong" | "weak" | null {
  const n = normSecretKeyName(name);
  if (STRONG_KEY_NAME_RE.test(n)) return "strong";
  if (WEAK_KEY_NAME_RE.test(n)) return "weak";
  return null;
}

export function isStrongSecretKeyName(name: string): boolean {
  return STRONG_KEY_NAME_RE.test(normSecretKeyName(name));
}

export const FULL_LINE_HEADER_RE =
  /^(?:authorization|proxy[-_]authorization|cookie|set[-_]cookie)$/i;

// Supports RSA/EC/OPENSSH/ENCRYPTED/PKCS8 PRIVATE KEY and PGP PRIVATE KEY BLOCK.
export const PRIVATE_KEY_MARKER_RE =
  /-----(BEGIN|END) ([A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?)-----/g;

export const URL_USERINFO_LOCAL_RE =
  /(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^/\s:@]+:)[^@\s/]+(@)/gi;

export const URL_USERINFO_EGRESS_RE =
  /\b([a-z][a-z0-9+.-]{0,31}:\/\/)([^/\s:@"'`]*):([^@\s/"'`]+)@/gi;

export const URL_SECRET_QUERY_RE =
  /([?&](?:sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|access_token|token|api_key|apikey|key|secret|password|passwd|pwd|passphrase|client_key|client_secret|auth_token|cookie|session)=)([^&\s"'`#\\]+)/gi;

export const CLI_SECRET_FLAG_RE =
  /(--(?:password|passwd|pwd|passphrase|token|secret|api-key|apikey|access-token|client-secret|client-key|private-key|auth-token|credentials?|cookie)(?:=|\s+))("[^"]*"|'[^']*'|[^\s"'`]+)/gi;

export const CONN_STRING_SECRET_RE =
  /\b(AccountKey|SharedAccessKey|SharedAccessSignature|SharedSecret)=([^;"'`\s\\]+)/gi;

export const COMMON_VENDOR_PATTERNS: readonly RegExp[] = [
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, // JWT
  /\bsk-(?:proj-|ant-(?:api\d+-)?|live-|svcacct-)?[A-Za-z0-9_-]{8,}/g, // OpenAI / Anthropic
  /\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{8,}/g, // Stripe
  /\bwhsec_[0-9A-Za-z]{8,}/g, // Stripe webhook secret
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\bya29\.[0-9A-Za-z_-]{12,}/g, // Google OAuth access token
  /\bxox[abposr]-[0-9A-Za-z-]{10,}/g, // Slack token
  /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g, // Slack webhook
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b/g, // AWS access key id
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, // SendGrid
  /\bhf_[A-Za-z0-9]{20,}/g, // Hugging Face
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab PAT
];

// Local redaction keeps short fixture tokens covered (runs after assignment redaction).
export const LOCAL_VENDOR_PATTERNS: readonly RegExp[] = [
  ...COMMON_VENDOR_PATTERNS,
  /\b(?:gh[pousr]_[\w-]+|github_pat_[\w-]+)/g, // GitHub
  /\bnpm_[\w-]+/g, // npm
];

// Egress redaction uses stricter lengths for gh*/npm_ to avoid source identifier false positives.
export const EGRESS_VENDOR_PATTERNS: readonly RegExp[] = [
  ...COMMON_VENDOR_PATTERNS,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, // GitHub
  /\bnpm_[A-Za-z0-9]{30,}/g, // npm
];
