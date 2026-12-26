import { describe, expect, test } from "vitest";
import {
  DEFAULT_MAX_BYTES,
  buildEgressPayload,
  canonicalPayload,
  hasResidualSecret,
  isSensitivePath,
  redactHunkLines,
  redactText,
  shannonEntropy,
} from "../src/semantic/redact-egress";
import type { Line } from "../src/types";

// Vendor-prefixed fixtures are assembled at runtime so that this file never
// contains a literal token that external secret scanners would flag.
const j = (...parts: string[]) => parts.join("");

const rows = (file: string, lines: string[], start = 1): Line[] =>
  lines.map((text, i) => ({ file, line: start + i, text, added: true }));

const payloadOf = (file: string, lines: string[]) =>
  buildEgressPayload({ sets: [rows(file, lines)] });

type Positive = { id: string; file: string; lines: string[]; secrets: string[] };

// The first 16 entries reproduce the N01 leak classes (suffix-named key/value
// pairs that the old `\b` regex missed, plus the vendor/format gaps).
const POSITIVE: Positive[] = [
  { id: "N01-01 client_secret", file: "app.py", lines: ["client_secret = 'Zx9pQ2mN7vB4cL1kJ8hG'"], secrets: ["Zx9pQ2mN7vB4cL1kJ8hG"] },
  { id: "N01-02 access_token", file: "src/config.ts", lines: ['  access_token: "q7pL2mN9vB4cK1jH8gFa",'], secrets: ["q7pL2mN9vB4cK1jH8gFa"] },
  { id: "N01-03 DB_PASSWORD env", file: "deploy.sh", lines: ["DB_PASSWORD=Sup3rS3cretPass!"], secrets: ["Sup3rS3cretPass!"] },
  { id: "N01-04 aws_secret_access_key", file: "settings.ini", lines: ["aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"], secrets: ["wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"] },
  { id: "N01-05 NEBIUS_API_KEY", file: "scripts/run.sh", lines: ["export NEBIUS_API_KEY=v1.CmQKHHN0YXRpY2tleS1lMDBxYjN2"], secrets: ["v1.CmQKHHN0YXRpY2tleS1lMDBxYjN2", "CmQKHHN0YXRpY2tleS1lMDBxYjN2"] },
  { id: "N01-06 apiKey camel", file: "src/client.ts", lines: ['const apiKey = "AbCdEf123456GhIjKl789";'], secrets: ["AbCdEf123456GhIjKl789"] },
  { id: "N01-07 secretKey", file: "src/s3.ts", lines: ["  secretKey: 'q8W3e7R1t5Y9u2I6o4P0',"], secrets: ["q8W3e7R1t5Y9u2I6o4P0"] },
  { id: "N01-08 x-api-key header index", file: "src/http.ts", lines: ['headers["x-api-key"] = "f3a9c2e17b5d4086a1e2";'], secrets: ["f3a9c2e17b5d4086a1e2"] },
  { id: "N01-09 bearer jwt", file: "notes.http", lines: ["Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlX3ZhbHVl"], secrets: ["eyJhbGciOiJIUzI1NiJ9", "c2lnbmF0dXJlX3ZhbHVl"] },
  { id: "N01-10 stripe api_key", file: "billing.py", lines: [j('stripe.api_key = "', "sk_", "live_", '51H8xYzAbCdEfGhIjKlMnOpQr"')], secrets: ["51H8xYzAbCdEfGhIjKlMnOpQr"] },
  { id: "N01-11 GITHUB_TOKEN", file: "ci/env.sh", lines: [j("GITHUB_TOKEN=", "ghp_", "1234567890abcdefghijABCDEFGHIJ123456")], secrets: ["1234567890abcdefghijABCDEFGHIJ123456"] },
  { id: "N01-12 postgres url creds", file: "src/db.ts", lines: ['const url = "postgres://admin:hunter2pass@db.example.com:5432/app";'], secrets: ["hunter2pass", "admin:"] },
  { id: "N01-13 inline PEM json", file: "sa.json", lines: ['  "private_key": "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\n-----END PRIVATE KEY-----\\n",'], secrets: ["MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "PRIVATE KEY"] },
  { id: "N01-14 dotted password", file: "src/user.ts", lines: ['user.password = "correct-horse-battery";'], secrets: ["correct-horse-battery"] },
  { id: "N01-15 python token", file: "app/auth.py", lines: ['token = "tok_8f7e6d5c4b3a2918"'], secrets: ["tok_8f7e6d5c4b3a2918"] },
  { id: "N01-16 refresh_token", file: "src/oauth.ts", lines: ["  refresh_token: 'rt-9Kp2Lm4Nq7',"], secrets: ["rt-9Kp2Lm4Nq7"] },

  { id: "openai project key", file: "src/ai.ts", lines: [j('callModel("', "sk-", "proj-", 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");')], secrets: ["AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"] },
  { id: "anthropic key", file: "src/ai2.ts", lines: [j("const k = '", "sk-", "ant-api03-", "Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2';")], secrets: ["Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2"] },
  { id: "google api key", file: "src/maps.js", lines: [j('loadMaps("', "AIza", 'SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY");')], secrets: ["SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY"] },
  { id: "google oauth", file: "src/gcp.py", lines: [j("creds = load(", "'ya29", ".a0AfH6SMBxQ1w2e3r4t5y6u7i8o9p0')")], secrets: ["a0AfH6SMBxQ1w2e3r4t5y6u7i8o9p0"] },
  { id: "slack bot", file: "src/slack.ts", lines: [j('post("', "xoxb-", '123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx");')], secrets: ["AbCdEfGhIjKlMnOpQrStUvWx", "123456789012-1234567890123"] },
  { id: "slack user", file: "src/slack2.ts", lines: [j("const t = '", "xoxp-", "987654321098-ZyXwVuTsRqPo';")], secrets: ["987654321098-ZyXwVuTsRqPo"] },
  { id: "slack webhook", file: "src/notify.py", lines: [j('requests.post("https://hooks.', "slack.com/services/", 'T0ABCDEF1/B0ABCDEF2/Xy12Zw34Vu56Ts78Rq90PoNm")')], secrets: ["Xy12Zw34Vu56Ts78Rq90PoNm", "T0ABCDEF1"] },
  { id: "stripe restricted", file: "src/pay.ts", lines: [j("stripe(", "'rk_", "live_", "9Ab8Cd7Ef6Gh5Ij4Kl3Mn')")], secrets: ["9Ab8Cd7Ef6Gh5Ij4Kl3Mn"] },
  { id: "stripe test", file: "src/pay2.ts", lines: [j("init(", "'sk_", "test_", "4eC39HqLyjWDarjtT1zdp7dc')")], secrets: ["4eC39HqLyjWDarjtT1zdp7dc"] },
  { id: "stripe webhook secret", file: "src/hook.ts", lines: [j("verify(body, '", "whsec_", "Aa1Bb2Cc3Dd4Ee5Ff6Gg7')")], secrets: ["Aa1Bb2Cc3Dd4Ee5Ff6Gg7"] },
  { id: "github oauth gho", file: "src/gh.ts", lines: [j("auth('", "gho_", "16C7e42F292c6912E7710c838347Ae178B4a')")], secrets: ["16C7e42F292c6912E7710c838347Ae178B4a"] },
  { id: "github ghu", file: "src/gh2.ts", lines: [j("use('", "ghu_", "AbCdEfGhIjKlMnOpQrStUvWx0123456789')")], secrets: ["AbCdEfGhIjKlMnOpQrStUvWx0123456789"] },
  { id: "github ghs", file: "src/gh3.ts", lines: [j("use('", "ghs_", "ZyXwVuTsRqPoNmLkJiHg9876543210')")], secrets: ["ZyXwVuTsRqPoNmLkJiHg9876543210"] },
  { id: "github ghr", file: "src/gh4.ts", lines: [j("use('", "ghr_", "1a2B3c4D5e6F7g8H9i0J1k2L3m4N')")], secrets: ["1a2B3c4D5e6F7g8H9i0J1k2L3m4N"] },
  { id: "github fine-grained pat", file: "src/gh5.ts", lines: [j("const githubToken = '", "github_pat_", "11AAAAAAA0abcdefghijkl_MNOPQRSTUVWXYZabcdefghijklmnop0123';")], secrets: ["11AAAAAAA0abcdefghijkl_MNOPQRSTUVWXYZabcdefghijklmnop0123"] },
  { id: "npm token", file: "scripts/publish.js", lines: [j("run('", "npm_", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789')")], secrets: ["AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"] },
  { id: "aws AKIA", file: "src/aws.ts", lines: [j("const id = '", "AKIA", "IOSFODNN7EXAMPLE';")], secrets: ["IOSFODNN7EXAMPLE"] },
  { id: "aws ASIA", file: "src/aws2.py", lines: [j("key_id = '", "ASIA", "Y34FZKBOKMUTVV7A'")], secrets: ["Y34FZKBOKMUTVV7A"] },
  { id: "azure storage conn string", file: "appsettings.json", lines: ['  "Storage": "DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;EndpointSuffix=core.windows.net"'], secrets: ["Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq"] },
  { id: "azure sas signature", file: "src/blob.ts", lines: ['const u = "https://acct.blob.core.windows.net/c/b?sv=2020-08-04&sig=AbCd%2FEfGh123456789";'], secrets: ["AbCd%2FEfGh123456789"] },
  { id: "gcp private_key_id", file: "sa-prod.json", lines: ['  "private_key_id": "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",'], secrets: ["a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"] },
  { id: "gcp client_email", file: "sa-prod2.json", lines: ['  "client_email": "svc-runner@proj-123.iam.gserviceaccount.com",'], secrets: ["svc-runner@proj-123", "svc-runner"] },
  { id: "sendgrid", file: "src/mail.ts", lines: [j("mail.setApiKey('", "SG.", "abcdefghijklmnopqrstuv.ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg')")], secrets: ["abcdefghijklmnopqrstuv.ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg"] },
  { id: "huggingface", file: "src/hf.py", lines: [j("login('", "hf_", "AbCdEfGhIjKlMnOpQrStUvWxYz01234567')")], secrets: ["AbCdEfGhIjKlMnOpQrStUvWxYz01234567"] },
  {
    id: "multiline RSA PEM",
    file: "src/keys.ts",
    lines: [
      "const pem = `",
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEpAIBAAKCAQEA3Tz2mr7SZiAMfQyuvBjM9Oi0Z1sPq2xYvBcD4eF5gH6iJ7kL",
      "8mN9oP0qR1sT2uV3wX4yZ5aB6cD7eF8gH9iJ0kL1mN2oP3qR4sT5uV6wX7yZ8aB9",
      "-----END RSA PRIVATE KEY-----",
      "`;",
    ],
    secrets: ["MIIEpAIBAAKCAQEA3Tz2mr7SZiAMfQyuvBjM9Oi0Z1sPq2xYvBcD4eF5gH6iJ7kL", "8mN9oP0qR1sT2uV3wX4yZ5aB6cD7eF8gH9iJ0kL1mN2oP3qR4sT5uV6wX7yZ8aB9", "PRIVATE KEY"],
  },
  {
    id: "multiline OPENSSH PEM",
    file: "deploy/key.txt",
    lines: [
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
      "QyNTUxOQAAACDsomeKeyMaterialHereXyZ0123456789abcdefABCDEF==",
      "-----END OPENSSH PRIVATE KEY-----",
    ],
    secrets: ["b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW", "QyNTUxOQAAACDsomeKeyMaterialHereXyZ0123456789abcdefABCDEF"],
  },
  {
    id: "multiline EC PEM",
    file: "src/ec.py",
    lines: [
      'EC = """-----BEGIN EC PRIVATE KEY-----',
      "MHcCAQEEIBkg4LVWM9nuwNSk3yByxZpYRTBnVJk5oeGt0Fz4vBqZoAoGCCqGSM49",
      '-----END EC PRIVATE KEY-----"""',
    ],
    secrets: ["MHcCAQEEIBkg4LVWM9nuwNSk3yByxZpYRTBnVJk5oeGt0Fz4vBqZoAoGCCqGSM49"],
  },
  { id: "standalone jwt", file: "tests/auth.test.ts", lines: ['const t = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";'], secrets: ["dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", "eyJzdWIiOiIxMjM0NTY3ODkwIn0"] },
  { id: "nebius jwt key", file: "src/nebius.ts", lines: ['const NEBIUS_API_KEY = "eyJraWQiOiJuZWJpdXMifQ.eyJzdWIiOiJzZXJ2aWNlLWFjY291bnQifQ.Zm9vYmFyYmF6cXV4";'], secrets: ["eyJraWQiOiJuZWJpdXMifQ", "Zm9vYmFyYmF6cXV4"] },
  { id: "basic auth header", file: "api.http", lines: ["Authorization: Basic dXNlcjpwYXNzd29yZA=="], secrets: ["dXNlcjpwYXNzd29yZA=="] },
  { id: "token auth header", file: "api2.http", lines: ["Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"], secrets: ["9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"] },
  { id: "curl bearer", file: "scripts/curl.sh", lines: ['curl -H "Authorization: Bearer abc123def456ghi789" https://api.example.com'], secrets: ["abc123def456ghi789"] },
  { id: "cli password flag", file: "scripts/db.sh", lines: ["psql --password hunter2X --host db"], secrets: ["hunter2X"] },
  { id: "cli token flag", file: "scripts/deploy.sh", lines: ["deploy --token=abc123xyz --env prod"], secrets: ["abc123xyz"] },
  { id: "mongodb srv creds", file: "src/mongo.ts", lines: ['connect("mongodb+srv://appuser:p%40ssw0rd@cluster0.mongodb.net/db");'], secrets: ["p%40ssw0rd", "appuser"] },
  { id: "redis empty user", file: "src/cache.ts", lines: ['const r = "redis://:s3cr3tRedis@cache:6379";'], secrets: ["s3cr3tRedis"] },
  { id: "git https creds", file: "scripts/clone.sh", lines: ["git clone https://octo:token123abc@github.com/org/repo.git"], secrets: ["token123abc", "octo:"] },
  { id: "amqp creds", file: "src/queue.py", lines: ['BROKER = "amqp://guest:guestpass99@rabbit:5672//"'], secrets: ["guestpass99"] },
  { id: "email", file: "src/team.ts", lines: ['const owner = "alice.smith@company.com";'], secrets: ["alice.smith@company.com", "alice.smith"] },
  { id: "email plus", file: "tests/mail.test.ts", lines: ["send('bob+test@example.org')"], secrets: ["bob+test@example.org"] },
  { id: "phone intl id", file: "src/contact.ts", lines: ['const phone = "+62 812-3456-7890";'], secrets: ["812-3456-7890"] },
  { id: "phone us parens", file: "src/contact2.ts", lines: ['const phone = "(555) 123-4567";'], secrets: ["123-4567"] },
  { id: "phone us dashed", file: "src/contact3.py", lines: ['PHONE = "555-123-4567"'], secrets: ["555-123-4567"] },
  { id: "phone intl spaced", file: "src/contact4.ts", lines: ['call("+1 415 555 2671");'], secrets: ["415 555 2671"] },
  { id: "ip 10/8", file: "src/net.ts", lines: ['const db = "10.0.12.34";'], secrets: ["10.0.12.34"] },
  { id: "ip 172.16", file: "src/net2.ts", lines: ["const gw = '172.16.5.4';"], secrets: ["172.16.5.4"] },
  { id: "ip 172.31", file: "src/net3.py", lines: ["HOST = '172.31.255.1'"], secrets: ["172.31.255.1"] },
  { id: "ip 192.168", file: "src/net4.ts", lines: ['fetchFrom("http://192.168.1.100:8080/api");'], secrets: ["192.168.1.100"] },
  { id: "internal host", file: "src/svc.ts", lines: ['const api = "db01.prod.internal";'], secrets: ["db01.prod.internal", "db01"] },
  { id: "local host", file: "src/svc2.ts", lines: ["const printer = 'printer.local';"], secrets: ["printer.local"] },
  { id: "corp host yaml", file: "deploy/values.yaml", lines: ["host: build.corp"], secrets: ["build.corp"] },
  { id: "entropy base64", file: "src/blob2.ts", lines: ['const blob = "Q2xhc3NpZmllZDpyYW5kb21fc2VjcmV0X2RhdGFfOTg3NjU0MzIx";'], secrets: ["Q2xhc3NpZmllZDpyYW5kb21fc2VjcmV0X2RhdGFfOTg3NjU0MzIx"] },
  { id: "entropy random", file: "src/init.ts", lines: ['init("x9F2kL8mQ4vN7bR1tY6wZ3cH5jP0sD2g");'], secrets: ["x9F2kL8mQ4vN7bR1tY6wZ3cH5jP0sD2g"] },
  { id: "windows user path", file: "src/paths.ts", lines: ['const p = "C:\\\\Users\\\\jdoe_private\\\\project\\\\x.ts";'], secrets: ["jdoe_private"] },
  { id: "posix home path", file: "scripts/cache.sh", lines: ["rm -rf /home/jdoe_private/.cache/app"], secrets: ["jdoe_private"] },
  { id: "python password", file: "src/legacy.py", lines: ['password = "hunter2"'], secrets: ["hunter2"] },
  { id: "yaml PASSWORD", file: "docker-compose.yml", lines: ['      PASSWORD: "letmein123"'], secrets: ["letmein123"] },
  { id: "json apiKey", file: "config/app.json", lines: ['  "apiKey": "live_9f8e7d6c5b4a",'], secrets: ["live_9f8e7d6c5b4a"] },
  { id: "os.environ index", file: "src/settings.py", lines: ['os.environ["SECRET_KEY"] = "django-insecure-abc123xyz"'], secrets: ["django-insecure-abc123xyz"] },
  { id: "process.env assignment", file: "src/boot.ts", lines: ['process.env.SESSION_SECRET = "keyboard-cat-42";'], secrets: ["keyboard-cat-42"] },
  { id: "setter auth_token", file: "src/store.ts", lines: ['config.set("auth_token", "at_55aa66bb77cc");'], secrets: ["at_55aa66bb77cc"] },
  { id: "export signing secret", file: "scripts/slack.sh", lines: ["export SLACK_SIGNING_SECRET=8f742231b10e8888abcd99yyyzzz85a5"], secrets: ["8f742231b10e8888abcd99yyyzzz85a5"] },
  { id: "xml config password", file: "web.config", lines: ['<add key="DbPassword" value="P@ssw0rd!"/>'], secrets: ["P@ssw0rd!"] },
  { id: "properties password", file: "application.properties", lines: ["spring.datasource.password=Winter2024!"], secrets: ["Winter2024!"] },
  { id: "database url with private ip", file: "deploy/app.sh", lines: ["DATABASE_URL=postgresql://app:pg_pass_77@10.1.2.3/db"], secrets: ["pg_pass_77", "10.1.2.3"] },
  { id: "clientSecret camel", file: "src/oidc.ts", lines: ['  clientSecret: "cs_8d7f6e5a4b3c2d1e",'], secrets: ["cs_8d7f6e5a4b3c2d1e"] },
  { id: "python kwarg passwd", file: "src/conn.py", lines: ['def connect(passwd="tiger123"):'], secrets: ["tiger123"] },
  { id: "yaml api-key", file: "deploy/values-api.yaml", lines: ["api-key: 0a1b2c3d4e5f6g7h8i9j"], secrets: ["0a1b2c3d4e5f6g7h8i9j"] },
  { id: "http x-api-key", file: "requests.http", lines: ["x-api-key: 9ae8f7c6b5d4"], secrets: ["9ae8f7c6b5d4"] },
  { id: "pydantic annotated", file: "src/conf.py", lines: ['    db_password: str = "Pg-Secret-2024"'], secrets: ["Pg-Secret-2024"] },
  { id: "query token param", file: "src/link.ts", lines: ['const link = "https://example.com/dl?file=a.zip&token=dl-77aa88bb99";'], secrets: ["dl-77aa88bb99"] },
];

const NEGATIVE: { file: string; text: string }[] = [
  { file: "src/a.ts", text: 'import { readFileSync } from "node:fs";' },
  { file: "src/a.ts", text: 'import type { Receipt } from "../types";' },
  { file: "src/a.ts", text: "const token = getToken(request);" },
  { file: "src/a.ts", text: "export const tokenizer = new Tokenizer();" },
  { file: "src/a.ts", text: "function validatePassword(input: string): boolean {" },
  { file: "src/a.ts", text: "if (!user.passwordHash) return false;" },
  { file: "src/a.ts", text: "const PASSWORD_MIN_LENGTH = 12;" },
  { file: "src/a.ts", text: "  password: string;" },
  { file: "src/a.py", text: 'token = request.headers.get("Authorization")' },
  { file: "src/a.ts", text: 'const sha = "d959382";' },
  { file: "src/a.ts", text: 'const commit = "d959382a790a6adb06d8beffd03ae613f3b312d5";' },
  { file: "src/a.ts", text: 'const id = "550e8400-e29b-41d4-a716-446655440000";' },
  { file: "src/a.ts", text: "// NOTE: refresh the token before it expires" },
  { file: "src/a.py", text: "# Compute the secret sharing threshold" },
  { file: "tests/a.test.ts", text: 'expect(result.status).toBe("PASS");' },
  { file: "src/a.ts", text: 'const url = "https://api.example.com/v1/users";' },
  { file: "src/a.ts", text: 'const docs = "https://github.com/raja-yami/verdictgate#readme";' },
  { file: "src/a.ts", text: 'import getOr from "lodash/fp/getOr";' },
  { file: "src/a.ts", text: "const re = /^[a-z0-9]+$/i;" },
  { file: "src/a.ts", text: "for (let i = 0; i < items.length; i++) {" },
  { file: "tests/test_a.py", text: "def test_login_rejects_bad_password(client):" },
  { file: "tests/test_a.py", text: "    assert response.status_code == 401" },
  { file: "src/a.py", text: "from django.contrib.auth import authenticate" },
  { file: "src/a.py", text: "class TokenBucket:" },
  { file: "src/a.py", text: "tokens_remaining = bucket.capacity - used" },
  { file: "src/a.ts", text: 'const sortKey = "createdAt";' },
  { file: "src/a.ts", text: 'const primaryKey = "id";' },
  { file: "src/a.ts", text: 'let keyboardLayout = "qwerty";' },
  { file: "src/a.ts", text: 'const monkey = "banana";' },
  { file: "src/a.ts", text: 'const authorName = "Jane";' },
  { file: "src/a.ts", text: 'const tokenType = "Bearer";' },
  { file: "src/a.ts", text: 'res.setHeader("Content-Type", "application/json");' },
  { file: "src/a.ts", text: 'const version = "1.2.3";' },
  { file: "src/a.ts", text: "const port = 5432;" },
  { file: "src/a.ts", text: 'const host = "localhost";' },
  { file: "src/a.ts", text: 'const dns = "8.8.8.8";' },
  { file: "src/a.ts", text: 'const date = "2026-12-26";' },
  { file: "src/a.ts", text: "const big = 1234567890;" },
  { file: "src/a.ts", text: 'const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";' },
  { file: "src/a.tsx", text: 'const css = "flex items-center justify-between rounded-lg";' },
  { file: "src/a.ts", text: 'throw new Error("Invalid password format");' },
  { file: "src/a.ts", text: 'logger.info("Rotating API keys for tenant", tenantId);' },
  { file: "src/a.ts", text: "const secretsManager = new SecretsManagerClient({ region });" },
  { file: "src/a.ts", text: "const getUserAuthenticationTokenFromHeaders = () => null;" },
  { file: "src/a.ts", text: "export function handleOAuthCallback(code: string) {" },
  { file: "src/a.ts", text: 'if (err) return res.status(500).json({ error: "internal" });' },
  { file: "src/a.ts", text: "const matrix = [[1, 2], [3, 4]];" },
  { file: "src/a.py", text: 'print(f"Hello {name}")' },
  { file: "src/a.ts", text: "return x + 1;" },
  { file: "src/a.ts", text: 'const PATH_SEP = "/";' },
  { file: "src/a.ts", text: "const key = event.key;" },
  { file: "src/a.ts", text: "const cacheKey = `user:${id}`;" },
  { file: "src/a.ts", text: 'const apiKeyHeader = "x-api-key";' },
  { file: "src/a.ts", text: 'const passwordLabel = "Password";' },
  { file: "src/a.ts", text: "const email = form.email.value;" },
  { file: "src/a.ts", text: '@Component({ selector: "app-root" })' },
  { file: "package.json", text: '  "dependencies": {' },
  { file: "package.json", text: '    "@types/node": "^20.19.43",' },
  { file: "src/a.py", text: 'pkg = "@scope/package-name"' },
  { file: "src/a.ts", text: "const seconds = 60 * 60 * 24;" },
  { file: "src/a.ts", text: 'const LOCAL_STORAGE_KEY = "app.settings";' },
  { file: "src/a.ts", text: 'window.localStorage.setItem("theme", "dark");' },
  { file: "src/a.ts", text: 'const query = "SELECT id, email FROM users WHERE id = $1";' },
  { file: "src/a.ts", text: "if (this.internal) return;" },
  { file: "src/a.ts", text: "const ttlMs = 15 * 60 * 1000;" },
  { file: "tests/a.test.ts", text: 'describe("auth middleware", () => {' },
  { file: "src/a.ts", text: "const secret = process.env.JWT_SECRET;" },
  { file: "src/a.py", text: 'secret = os.environ["JWT_SECRET"]' },
  { file: "src/a.ts", text: "const re2 = /\\b(?:password|token)\\b/;" },
  { file: "deploy/compose.yaml", text: 'version: "3.9"' },
  { file: "src/a.py", text: "pwd = os.getcwd()" },
  { file: "src/a.ts", text: "// Basic authentication is disabled in production" },
  { file: "src/a.ts", text: 'const ref = "refs/heads/main";' },
];

describe("N01 egress redaction corpus", () => {
  test("corpus sizes meet the >= 60 / >= 60 contract", () => {
    expect(POSITIVE.length).toBeGreaterThanOrEqual(60);
    expect(NEGATIVE.length).toBeGreaterThanOrEqual(60);
  });

  test.each(POSITIVE)("positive: $id never leaves the machine", (s) => {
    const p = payloadOf(s.file, s.lines);
    const wire = canonicalPayload(p.files);
    for (const secret of s.secrets) expect(wire).not.toContain(secret);
    // Either redacted in place or dropped by policy/fail-closed.
    expect(p.redactions + p.droppedHunks + p.droppedFiles.length).toBeGreaterThan(0);
  });

  test("aggregate: 0 positive samples leak in one combined payload", () => {
    const sets = POSITIVE.map((s, i) => rows(`corpus/${i}-${s.file.replaceAll("/", "_")}`, s.lines));
    const p = buildEgressPayload({ sets, maxBytes: 1024 * 1024, maxFiles: 1000 });
    const wire = canonicalPayload(p.files);
    const leaked = POSITIVE.filter((s) => s.secrets.some((x) => wire.includes(x)));
    expect(leaked.map((s) => s.id)).toEqual([]);
  });

  test.each(NEGATIVE)("negative: $text survives unchanged", ({ file, text }) => {
    const r = redactText(text, file);
    expect(r.text).toBe(text);
    expect(r.redactions).toBe(0);
    const p = payloadOf(file, [text]);
    expect(p.droppedHunks).toBe(0);
    expect(p.files[0].hunks[0].lines[0].text).toBe(text);
  });
});

describe("sensitive path denylist", () => {
  test.each([
    ".env",
    ".env.local",
    "config/.env.production",
    "server.key",
    "certs/tls.pem",
    "client.p12",
    "store.pfx",
    "id_rsa",
    "home/.ssh/id_ed25519.pub",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "terraform.tfstate",
    "infra/terraform.tfstate.backup",
    "aws-credentials.json",
    "config/secrets.yaml",
    ".secrets",
    "kubeconfig",
    "cluster.kubeconfig",
  ])("drops %s", (file) => {
    expect(isSensitivePath(file)).toBe(true);
    const p = payloadOf(file, ["harmless = 1"]);
    expect(p.files).toEqual([]);
    expect(p.droppedFiles).toEqual([file]);
  });

  test.each(["src/secretManager.ts", "src/auth/credentials.py", "src/keys.ts", "README.md", "src/env.ts"])(
    "keeps source file %s for content redaction",
    (file) => {
      expect(isSensitivePath(file)).toBe(false);
    },
  );
});

describe("safe line selection", () => {
  test("deleted lines are never sent, even if they hold secrets", () => {
    const set: Line[] = [
      { file: "src/a.ts", line: 3, text: 'const OLD_SECRET = "removed-zzz-111";', added: false },
      { file: "src/a.ts", line: 3, text: "const value = compute();", added: true },
    ];
    const p = buildEgressPayload({ sets: [set] });
    const wire = canonicalPayload(p.files);
    expect(wire).not.toContain("removed-zzz-111");
    expect(wire).not.toContain("OLD_SECRET");
    expect(p.files[0].hunks[0].lines).toEqual([{ line: 3, text: "const value = compute();", added: true }]);
  });

  test("context is limited to 2 unchanged lines from the post-change file", () => {
    const after = Array.from({ length: 12 }, (_, i) => `line${i + 1}();`).join("\n");
    const p = buildEgressPayload({
      sets: [[{ file: "src/a.ts", line: 6, text: "line6();", added: true }]],
      contexts: new Map([["src/a.ts", { after }]]),
      contextLines: 5,
    });
    const lines = p.files[0].hunks[0].lines;
    expect(lines.map((l) => l.line)).toEqual([4, 5, 6, 7, 8]);
    expect(lines.filter((l) => l.added).map((l) => l.line)).toEqual([6]);
  });

  test("absolute user paths are normalised", () => {
    const p = payloadOf("/home/jdoe_private/repo/src/a.ts", ["x();"]);
    expect(p.files[0].path).not.toContain("jdoe_private");
  });
});

describe("fail-closed", () => {
  test("truncated PEM (BEGIN without END) drops the whole hunk", () => {
    const p = payloadOf("src/k.ts", [
      "const k = `",
      "-----BEGIN PRIVATE KEY-----",
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7",
    ]);
    expect(p.droppedHunks).toBe(1);
    expect(p.files).toEqual([]);
  });

  test("orphan PEM END (body started outside hunk) drops the hunk", () => {
    const p = payloadOf("src/k.ts", ["Zm9v", "-----END PRIVATE KEY-----", "`;"]);
    expect(p.droppedHunks).toBe(1);
    expect(canonicalPayload(p.files)).not.toContain("Zm9v");
  });

  test("residual raw markers are detected", () => {
    expect(hasResidualSecret(['const marker = "PRIVATE KEY";'])).toBe(true);
    expect(hasResidualSecret(["A".repeat(10) + "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB"])).toBe(true);
    expect(hasResidualSecret(["const ok = 1;"])).toBe(false);
  });

  test("redaction is idempotent on its own output", () => {
    for (const s of POSITIVE) {
      const r = redactHunkLines(s.lines, s.file);
      if (r.unsafe) continue;
      expect(hasResidualSecret(r.lines, s.file)).toBe(false);
    }
  });

  test("hunks that mention PRIVATE KEY in code are dropped, others kept", () => {
    const p = buildEgressPayload({
      sets: [
        rows("src/a.ts", ['if (pem.includes("PRIVATE KEY")) throw Error("no");'], 1),
        rows("src/a.ts", ["const ok = 1;"], 20),
      ],
    });
    expect(p.droppedHunks).toBe(1);
    expect(p.hunkCount).toBe(1);
  });
});

describe("payload budget and hashing", () => {
  test("default budget is 24 KiB and truncation is reported honestly", () => {
    expect(DEFAULT_MAX_BYTES).toBe(24 * 1024);
    const big = Array.from({ length: 2000 }, (_, i) => `const value${i} = compute(${i});`);
    const p = payloadOf("src/big.ts", big);
    expect(p.truncated).toBe(true);
    expect(p.bytes).toBeLessThanOrEqual(24 * 1024);
    expect(p.bytes).toBe(Buffer.byteLength(canonicalPayload(p.files)));
    expect(p.hunkCount).toBe(1);
  });

  test("maxFiles = 20 by default; extra files mark truncated", () => {
    const sets = Array.from({ length: 25 }, (_, i) => rows(`src/f${String(i).padStart(2, "0")}.ts`, ["x();"]));
    const p = buildEgressPayload({ sets });
    expect(p.fileCount).toBe(20);
    expect(p.truncated).toBe(true);
  });

  test("small payloads are not truncated", () => {
    expect(payloadOf("src/a.ts", ["x();"]).truncated).toBe(false);
  });

  test("priority files and risky paths are sent first", () => {
    const sets = [rows("docs/a.md", ["hello"]), rows("src/util.ts", ["u();"]), rows("src/auth/login.ts", ["l();"]), rows("src/z.ts", ["z();"])];
    const p = buildEgressPayload({ sets, priorityFiles: ["src/z.ts"] });
    expect(p.files.map((f) => f.path)).toEqual(["src/z.ts", "src/auth/login.ts", "src/util.ts", "docs/a.md"]);
  });

  test("sha256 is stable and order independent of input set grouping", () => {
    const a = buildEgressPayload({ sets: [rows("src/a.ts", ["a();", "b();"]), rows("src/b.ts", ["c();"])] });
    const b = buildEgressPayload({ sets: [rows("src/b.ts", ["c();"]), rows("src/a.ts", ["a();", "b();"])] });
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.sha256).toBe(b.sha256);
    const c = buildEgressPayload({ sets: [rows("src/a.ts", ["a();", "B();"]), rows("src/b.ts", ["c();"])] });
    expect(c.sha256).not.toBe(a.sha256);
  });

  test("entropy helper behaves as documented", () => {
    expect(shannonEntropy("aaaa")).toBe(0);
    expect(shannonEntropy("x9F2kL8mQ4vN7bR1tY6wZ3cH5jP0sD2g")).toBeGreaterThan(4.5);
    expect(shannonEntropy("d959382a790a6adb06d8beffd03ae613f3b312d5")).toBeLessThanOrEqual(4);
  });
});
