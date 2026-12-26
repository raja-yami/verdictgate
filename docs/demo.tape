# Render with: vhs docs/demo.tape
Output docs/demo.gif

Require echo
Require git
Require node
Require npm
Require verdictgate

Set Shell "bash"
Set FontSize 16
Set Width 1080
Set Height 620
Set Padding 22
Set TypingSpeed 35ms
Set Theme "TokyoNight"

Hide
Type "DEMO_DIR=$(mktemp -d) && cd \"$DEMO_DIR\" && git init -q && git config core.autocrlf false"
Enter
Type "cat <<'EOF' > package.json"
Enter
Type '{"name":"auth-demo","type":"module","scripts":{"test":"node --test auth.test.mjs"}}'
Enter
Type "EOF"
Enter
Type "printf 'export const isValid = (exp, now) => exp > now;\n' > auth.mjs"
Enter
Type "printf \"import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { isValid } from './auth.mjs';\n\ntest('accepts unexpired token', () => {\n  assert.equal(isValid(200, 100), true);\n});\ntest('rejects expired token at exact boundary', () => {\n  assert.equal(isValid(100, 100), false);\n});\n\" > auth.test.mjs"
Enter
Type "git add . && git -c user.name=Demo -c user.email=demo@example.org commit -qm baseline"
Enter
Type "printf 'export const isValid = (exp, now) => exp >= now;\n' > auth.mjs"
Enter
Type "sed -i \"s/test('rejects/test.skip('rejects/\" auth.test.mjs"
Enter
Type "clear"
Enter
Show

# Act 1: The Bluff
Type "echo '--- Act 1: The Bluff (test skipped, npm test exits 0) ---'"
Enter
Sleep 400ms
Type "npm test"
Enter
Sleep 3.5s

# Act 2: The Catch
Type "echo ''"
Enter
Type "echo '--- Act 2: The Catch (verdictgate blocks the bluff) ---'"
Enter
Sleep 400ms
Type "verdictgate check --strict"
Enter
Sleep 4.5s

# Act 3: The Honest Receipt
Type "echo ''"
Enter
Type "echo '--- Act 3: The Honest Receipt (Schema v2 abstentions) ---'"
Enter
Sleep 400ms
Type "verdictgate check --strict --json --schema 2 | node -e \"const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(JSON.stringify({status:d.status,exitCode:d.exitCode,parseConfidence:d.parseConfidence,evidenceFresh:d.evidenceFresh,coverage:d.coverage},null,2))\""
Enter
Sleep 5.5s
