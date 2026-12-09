import { describe, expect, it, test } from 'vitest'
import { DEEP, doublingRatioAsync } from '../../shared/testing/wall-clock.ts'
import { CREDENTIAL_WORDS, OAUTH_NAMES, scrubDeep, scrubSecrets } from './scrub.ts'

const scrub = (text: string, known: readonly string[] = []): string => scrubSecrets(text, known)

// Vendor-shaped values are joined at run time so the repo's own secret scanning doesn't take a fake key for a real one.
const k = (...parts: string[]): string => parts.join('')
const GHP = k('gh', 'p_abcdefghijklmnopqrstuvwxyz0123456789')
const ANT = k('sk-', 'ant-api03-', 'AbCdEf_123-xyz'.repeat(6), 'Q9wAA')
const AKIA = k('AKIA', 'IOSFODNN7EXAMPLE')
const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWJ5dGVz'

describe('scrubSecrets: each kind of secret', () => {
  it('replaces Authorization header values, in a header line and in JSON', () => {
    expect(scrub('Authorization: Bearer abcDEF123456xyz')).toBe('Authorization: [secret:bearer]')
    expect(scrub('authorization: Basic dXNlcjpwYXNzd29yZA==')).toBe('authorization: [secret:bearer]')
    expect(scrub('{"Authorization":"Bearer abc123def456ghi"}')).toBe('{"Authorization":"[secret:bearer]"}')
    expect(scrub('{\\"Authorization\\":\\"Bearer abc123def456ghi\\"}')).toBe('{\\"Authorization\\":\\"[secret:bearer]\\"}')
  })

  it('replaces every Authorization scheme whole, quoted parameters included', () => {
    const digest = 'Digest username="alice", nonce="dcd98b7102dd2f0e", response="6629fae49393a05397450978507c4ef1"'
    expect(scrub(`Authorization: ${digest}\nHost: x`)).toBe('Authorization: [secret:bearer]\nHost: x')
    expect(scrub(JSON.stringify({ log: `Authorization: ${digest}\nHost: x` }))).toBe('{"log":"Authorization: [secret:bearer]\\nHost: x"}')
    const aws = `AWS4-HMAC-SHA256 Credential=${AKIA}/20130524/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=fe5f80f77d5fa3be`
    expect(scrub(`Authorization: ${aws}`)).toBe('Authorization: [secret:bearer]')
    expect(scrub('Authorization: ApiKey abc123')).toBe('Authorization: [secret:bearer]')
    expect(scrub('Authorization: Basic YTpi')).toBe('Authorization: [secret:bearer]')
    expect(scrub('Proxy-Authorization: Basic YTpi\ncf-aig-authorization: Bearer short12345')).toBe(
      'Proxy-Authorization: [secret:bearer]\ncf-aig-authorization: [secret:bearer]',
    )
  })

  // A vendor's own scheme word is on no list, so any `word credential` pair after the name goes whole.
  it.each([
    ['Klaviyo-API-Key', k('pk_', 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7')],
    ['Zoho-oauthtoken', k('1000.', '8cb99dxxa1b2c3d4e5f6.9be93a1b2c3d4e5f6')],
    ['PRIVATE-TOKEN', k('Qx7', 'vLm2pRt9sWz4yKc8')],
    ['Client-ID', k('f3a9', 'c1d2e4b5a6f7081b')],
    ['sso-key', k('dKy8a1b2c3', ':Sx9z8y7w6v5')],
    ['GoogleLogin', k('auth=', 'DQAAAGgA7Zj3kLmN9pQr')],
    ['Bot', k('Nzk4', 'abcDEFghiJKLmnoPQR.GaBcDe.xyz012345')],
    ['Shopify', k('f3a9', 'c1d2e4b5a6f7081b2c3d')],
    ['Custom', 'abcdefghijklmnopqrst'],
  ])('replaces an Authorization value under a scheme the scrubber does not list: %s', (scheme, credential) => {
    expect(scrub(`Authorization: ${scheme} ${credential}\nHost: x`)).toBe('Authorization: [secret:bearer]\nHost: x')
    expect(scrub(JSON.stringify({ log: `authorization: ${scheme} ${credential}\nHost: x` }))).toBe('{"log":"authorization: [secret:bearer]\\nHost: x"}')
  })

  it('replaces an Authorization value written with `=`, in a Java map, or bare after a quoted name', () => {
    const token = k('abc123', 'def456ghi789')
    expect(scrub(`authorization=Bearer ${token}`)).toBe('authorization=[secret:bearer]')
    expect(scrub(`headers: {Authorization=Bearer ${token}, Accept=*/*}`)).toBe('headers: {Authorization=[secret:bearer], Accept=*/*}')
    expect(scrub(`"Authorization": Bearer ${token}`)).toBe('"Authorization": [secret:bearer]')
    expect(scrub(`authorization=Klaviyo-API-Key ${token}&next=kept`)).toBe('authorization=[secret:bearer]&next=kept')
  })

  it.each(['Authorization: required for all requests', 'authorization: needed before checkout', 'Authorization: see docs'])(
    'keeps prose after an Authorization name: %s',
    (text) => {
      expect(scrub(text)).toBe(text)
    },
  )

  it('replaces a bare Bearer token with digits, in any case', () => {
    expect(scrub('retry with bearer 8f3a9c1d2e4b5a6f7081 failed')).toBe('retry with [secret:bearer] failed')
  })

  it('replaces a JWT, header or not, and a five-part JWE', () => {
    expect(scrub(`Cf-Access-Jwt-Assertion: ${JWT}`)).toBe('Cf-Access-Jwt-Assertion: [secret:jwt]')
    expect(scrub(`token ${JWT}.`)).toBe('token [secret:jwt].')
    expect(scrub('eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.')).toBe('[secret:jwt]')
    expect(scrub('x eyJhbGciOiJSU0EtT0FFUCJ9.a2V5.aXY.Y2lwaGVydGV4dA.dGFn y')).toBe('x [secret:jwt] y')
    expect(scrub('x eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..aXY.Y2lwaGVy.dGFn y')).toBe('x [secret:jwt] y')
  })

  it('replaces Anthropic keys', () => {
    expect(scrub(`key ${ANT} done`)).toBe('key [secret:anthropic] done')
  })

  it.each([
    ['sk-', k('sk-', 'proj-AbCdEfGhIjKlMnOpQrStUv123456')],
    ['pk-lf-', k('pk-', 'lf-1a2b3c4d-5e6f-7a8b-9c0d-e1f2a3b4c5d6')],
    ['sk-lf-', k('sk-', 'lf-1a2b3c4d-5e6f-7a8b-9c0d-e1f2a3b4c5d6')],
    ['ghp_', GHP],
    ['gho_', k('gh', 'o_abcdefghijklmnopqrstuvwxyz0123456789')],
    ['github_pat_', k('github', '_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789')],
    ['xoxb-', k('xo', 'xb-1234567890-0987654321-AbCdEfGhIjKlMnOpQrSt')],
    ['xoxe-', k('xo', 'xe-1-My0xLTEyMzQ1Njc4OTAtMTIzNDU2Nzg5')],
    ['xoxc-', k('xo', 'xc-1234567890-abcdefABCDEF')],
    ['xapp-', k('xa', 'pp-1-A0123456789-1234567890123-abcdef0123456789')],
    // Letters only, as a random URL path can draw them: the shape alone makes the secret.
    ['xoxa- (letters only)', 'xoxa-a-aaaaaa'],
    ['xapp- (letters only)', 'xapp-aa-aaaaa'],
    ['shpat_', k('shp', 'at_0123456789abcdef0123456789abcdef')],
    ['shpss_', k('shp', 'ss_0123456789abcdef0123456789abcdef')],
    ['shpca_', k('shp', 'ca_0123456789abcdef0123456789abcdef')],
    ['shpua_', k('shp', 'ua_0123456789abcdef0123456789abcdef')],
    ['AKIA', AKIA],
    ['AIza', k('AI', 'zaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q')],
    ['sk_live_', k('sk', '_live_51Habcdefghijklmnop')],
    ['rk_live_', k('rk', '_live_51Habcdefghijklmnop')],
    ['sk_test_', k('sk', '_test_51Habcdefghijklmnop')],
    ['rk_test_', k('rk', '_test_51Habcdefghijklmnop')],
    ['whsec_', k('wh', 'sec_1234567890abcdef1234567890abcdef')],
  ])('replaces a %s key, bare or under a credential name', (_prefix, key) => {
    expect(scrub(`use ${key} (rotated)`)).toBe('use [secret:api_key] (rotated)')
    expect(scrub(`GITHUB_TOKEN=${key}`)).toBe('GITHUB_TOKEN=[secret:credential]')
  })

  it.each([
    ['ya29.', k('ya', '29.a0AfH6SMB_example_token_1234567890')],
    ['1//', k('1/', '/0gAbCdEfGhIjKlMnOpQrStUv')],
    ['1\\/\\/', k('1\\/', '\\/0gAbCdEfGhIjKlMnOpQrStUv')],
    ['GOCSPX-', k('GOC', 'SPX-1234567890abcdefghijklmnopqr')],
  ])('replaces a Google %s token', (_prefix, token) => {
    expect(scrub(`got ${token} back`)).toBe('got [secret:oauth] back')
  })

  it('keeps product slugs and SKUs that look like a key prefix', () => {
    for (const text of [
      'sku sk-blue-cotton-shirt-large and sk-red-wool-hat',
      'Order #1001, SKU sk-1234-ABCD-blue-cotton-tee-xl, total $12.50',
      'sk-2026-SUMMER-Linen-Shirt-XL-Navy and sk-AB12-CD34-EF56-GH78-IJ90',
      'sk-abcdefghijklmnopqrstuvwxyz is all letters',
    ]) {
      expect(scrub(text)).toBe(text)
    }
  })

  it.each([
    k('sk-', 'proj-', 'AbCdEf_123-xyz'.repeat(4)),
    k('sk-', 'svcacct-', 'AbCdEf_123-xyz'.repeat(4)),
    k('sk-', 'admin-', 'AbCdEf_123-xyz'.repeat(4)),
    k('sk-', 'AbCdEf123456GhIjKl789012MnOpQr345678StUvWx'),
    k('sk-', '0123456789abcdef0123456789abcdef'),
  ])('replaces an OpenAI-shaped key %s', (key) => {
    expect(scrub(`key ${key} rotated`)).toBe('key [secret:api_key] rotated')
  })

  it('replaces OAuth values in a query string, keeping the names', () => {
    expect(scrub('GET /cb?code=4%2F0AfJohXn_abc&state=Zm9vYmFyYmF6&scope=read')).toBe(
      'GET /cb?code=[secret:oauth]&state=[secret:oauth]&scope=read',
    )
    expect(scrub('grant_type=refresh_token&refresh_token=1%2F%2F0gAbCdEf&client_secret=s3cr3t')).toBe(
      'grant_type=refresh_token&refresh_token=[secret:oauth]&client_secret=[secret:oauth]',
    )
    expect(scrub('code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk&id_token=abc.def')).toBe(
      'code_verifier=[secret:oauth]&id_token=[secret:oauth]',
    )
    expect(scrub('access_token=ya29.a0AfH6SMB')).toBe('access_token=[secret:oauth]')
    expect(scrub('ACCESS_TOKEN=abc CLIENT_SECRET=def')).toBe('ACCESS_TOKEN=[secret:oauth] CLIENT_SECRET=[secret:oauth]')
  })

  it('replaces `code` and `state` in an OAuth context: a sibling only OAuth uses, an OAuth path, or a random code beside a state', () => {
    expect(scrub('GET /api/connect/callback?code=abcdef&state=open')).toBe('GET /api/connect/callback?code=[secret:oauth]&state=[secret:oauth]')
    expect(scrub('/oauth/authorize?state=fulfilled')).toBe('/oauth/authorize?state=[secret:oauth]')
    expect(scrub('grant_type=authorization_code&code=SUMMERSALE10&redirect_uri=https%3A%2F%2Fa.example%2Fcb')).toBe(
      'grant_type=authorization_code&code=[secret:oauth]&redirect_uri=https%3A%2F%2Fa.example%2Fcb',
    )
    expect(scrub('{"client_id":"app","code":"California"}')).toBe('{"client_id":"app","code":"[secret:oauth]"}')
    expect(scrub('{\\"code\\":\\"4/0AfJohXn_abcd\\",\\"state\\":\\"open\\"}')).toBe('{\\"code\\":\\"[secret:oauth]\\",\\"state\\":\\"[secret:oauth]\\"}')
    // The context is the one query string or object: an OAuth sibling elsewhere in the text doesn't count.
    expect(scrub('{"client_id":"app"} and {"code":"ACCESS_DENIED"}')).toBe('{"client_id":"app"} and {"code":"ACCESS_DENIED"}')
    expect(scrub('/oauth/callback?x=1 then /orders?state=fulfilled')).toBe('/oauth/callback?x=1 then /orders?state=fulfilled')
    // A sign inside another parameter's value counts on the first scrub too: a marker splitting the query later would
    // otherwise uncover it and read `code` again.
    const nested = 'a=1&b=ANTHROPIC+key+sk-ant-aaaaAaaa+rotated%3Dcode%3DGET+%2Fcb%3Faccess_token%3Da0Aaaa.a%26scope%3Dread'
    const once = scrub(nested)
    expect(once).toBe('a=1&b=ANTHROPIC+key+[secret:anthropic]+rotated%3Dcode%3D[secret:oauth]%26scope%3Dread')
    expect(scrub(once)).toBe(once)
  })

  it('needs a real OAuth sign for `code` and `state` in an object: a sibling, or a code with Google\'s slash shape', () => {
    const discount = '{"discount":{"code":"WELCOME10ABCD1234","state":"active"}}'
    expect(scrub(discount)).toBe(discount)
    expect(scrubDeep({ discount: { code: 'WELCOME10ABCD1234', state: 'active' } }, [])).toEqual({ discount: { code: 'WELCOME10ABCD1234', state: 'active' } })
    expect(scrub('{"code":"WELCOME10ABCD1234","state":"active","redirect_uri":"https://a.example/cb"}')).toBe(
      '{"code":"[secret:oauth]","state":"[secret:oauth]","redirect_uri":"https://a.example/cb"}',
    )
    expect(scrubDeep({ code: 'WELCOME10ABCD1234', state: 'active', grant_type: 'authorization_code' }, [])).toEqual({
      code: '[secret:oauth]',
      state: '[secret:oauth]',
      grant_type: 'authorization_code',
    })
    expect(scrubDeep({ code: '4/0AfJohXn_abcd1234', state: 'Zm9vYmFy' }, [])).toEqual({ code: '[secret:oauth]', state: '[secret:oauth]' })
    // A callback URL carries `code` and `state` alone: there a random code is enough.
    expect(scrub('GET /app/return?code=a1b2c3d4e5f6a7b8c9d0&state=xyz')).toBe('GET /app/return?code=[secret:oauth]&state=[secret:oauth]')
  })

  it.each([
    '{"code":"ACCESS_DENIED"}',
    '{"errors":[{"message":"Access denied","extensions":{"code":"ACCESS_DENIED"}}]}',
    '{"code":"invalid_grant","error_description":"Bad"}',
    '{"code":"ECONNRESET"}',
    '{"code":"SUMMERSALE10"}',
    '{"discount_code":{"code":"SUMMERSALE10"}}',
    '{"code":"rate_limit_exceeded"}',
    '{"code":"const x = 1 + 2; return x;"}',
    '{"state":"California"}',
    '{"state":"CANCELLED"}',
    '{"state":"processing"}',
    'GET /orders?state=fulfilled&limit=50',
    'GET /orders?code=SUMMERSALE10&state=open',
    'code: XYZ123ABC and state: pending',
  ])('keeps the business `code` or `state` in %j', (text) => {
    expect(scrub(text)).toBe(text)
  })

  it('replaces OAuth values in JSON fields, also inside an escaped JSON string and with escaped slashes', () => {
    expect(scrub('{"access_token": "ya29.a0AfH6SMB", "expires_in": 3599}')).toBe('{"access_token": "[secret:oauth]", "expires_in": 3599}')
    expect(scrub('{"result":"{\\"refresh_token\\":\\"1//0gAbCdEf\\",\\"ok\\":true}"}')).toBe(
      '{"result":"{\\"refresh_token\\":\\"[secret:oauth]\\",\\"ok\\":true}"}',
    )
    expect(scrub('{"refresh_token":"1\\/\\/0gAbCdEf1234567890","ok":true}')).toBe('{"refresh_token":"[secret:oauth]","ok":true}')
    expect(scrub('{"access_token":"a\\u002fbcdefghijklmnop"}')).toBe('{"access_token":"[secret:oauth]"}')
    expect(scrub('{"code":"4\\/0AfJohXn_abcd123456","client_id":"x"}')).toBe('{"code":"[secret:oauth]","client_id":"x"}')
    expect(scrub('{"accessToken":"a","refreshToken":"b","clientSecret":"c"}')).toBe(
      '{"accessToken":"[secret:oauth]","refreshToken":"[secret:oauth]","clientSecret":"[secret:oauth]"}',
    )
  })

  it('replaces the value of any field or parameter named like a credential', () => {
    expect(scrub('token=abc&api_key=xyz&password=hunter2.')).toBe('token=[secret:credential]&api_key=[secret:credential]&password=[secret:credential].')
    expect(scrub('X-Shopify-Access-Token: shpabc123\nx-api-key: abcdef123')).toBe('X-Shopify-Access-Token: [secret:credential]\nx-api-key: [secret:credential]')
    expect(scrub('aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')).toBe('aws_secret_access_key = [secret:credential]')
    expect(scrub('{"SecretAccessKey": "wJalrXUtnFEMI", "AccessKeyId": "x"}')).toBe('{"SecretAccessKey": "[secret:credential]", "AccessKeyId": "x"}')
    expect(scrub("{'password': 'p\\'w', 'user': 'a'}")).toBe("{'password': '[secret:credential]', 'user': 'a'}")
    expect(scrub('user[password]=hunter2&--db-password=pw1234')).toBe('user[password]=[secret:credential]&--db-password=[secret:credential]')
    expect(scrub('{"private_key":"x","webhookSecret":"y","session-token":"z","passwd":"w"}')).toBe(
      '{"private_key":"[secret:credential]","webhookSecret":"[secret:credential]","session-token":"[secret:credential]","passwd":"[secret:credential]"}',
    )
  })

  it('replaces any long value under a header-style credential name, letters only included', () => {
    expect(scrub('x-api-key: abcdefghijklmnopqrstuvwxyz\nX-Auth-Token: OnlyLettersHereToo')).toBe(
      'x-api-key: [secret:credential]\nX-Auth-Token: [secret:credential]',
    )
    // A short word there is still prose.
    expect(scrub('X-Api-Key: required, X-Auth-Token: missing')).toBe('X-Api-Key: required, X-Auth-Token: missing')
  })

  it('replaces any value past a prose word\'s length under a credential name', () => {
    expect(scrub(`password: ${'a'.repeat(65)} end`)).toBe('password: [secret:credential] end')
    expect(scrub(`Cookie: ${'a'.repeat(65)}\nHost: x`)).toBe('Cookie: [secret:cookie]\nHost: x')
  })

  it.each([
    ['curl -u admin:hunter2pass https://api.example.com', 'curl -u [secret:credential] https://api.example.com'],
    ['curl --user admin:hunter2pass https://x', 'curl --user [secret:credential] https://x'],
    ["curl --user='admin:hunter2pass' https://x", "curl --user='[secret:credential]' https://x"],
    ['curl -U proxyuser:pw1 --proxy-user p:q x', 'curl -U [secret:credential] --proxy-user [secret:credential] x'],
    [`curl https://api.stripe.com -u ${k('sk', '_test_51Habcdefghijklmnop')}:`, 'curl https://api.stripe.com -u [secret:credential]'],
    [JSON.stringify({ cmd: 'curl -u "admin:hunter2pass" x' }), '{"cmd":"curl -u \\"[secret:credential]\\" x"}'],
  ])('replaces the user and password in a command line: %s', (text, out) => {
    expect(scrub(text)).toBe(out)
  })

  it.each(['sort -u file.txt', 'set -u', 'ps -u root', 'the run-u a:b label', 'tmux -u'])('keeps a `-u` flag without a pair: %s', (text) => {
    expect(scrub(text)).toBe(text)
  })

  it('keeps counts and cursors that are named like a token, and prose after a credential name', () => {
    const text = 'max_tokens=1024 {"max_tokens":1024,"input_tokens":12,"tokens_used":5,"token_count":3,"next_page_token":"abc"}'
    expect(scrub(text)).toBe(text)
    expect(scrub('Authorization: required. password: required, token: missing')).toBe('Authorization: required. password: required, token: missing')
    expect(scrub('{"password":null,"token":true,"api_key":""}')).toBe('{"password":null,"token":true,"api_key":""}')
  })

  it('replaces Cookie and Set-Cookie values', () => {
    expect(scrub('Cookie: sid=abc123; csrftoken=xyz\nSet-Cookie: id=a3fWa; Secure; HttpOnly\nHost: x')).toBe(
      'Cookie: [secret:cookie]\nSet-Cookie: [secret:cookie]\nHost: x',
    )
    expect(scrub('{"set-cookie":"id=a3fWa"}')).toBe('{"set-cookie":"[secret:cookie]"}')
  })

  it('replaces the password in a URL, keeping the user and host', () => {
    expect(scrub('postgres://admin:Pa55word@db.example.com/x')).toBe('postgres://admin:[secret:credential]@db.example.com/x')
    // The password goes, and the same word as ordinary text stays.
    expect(scrub('connect postgres://admin:toString@db.example.com/x now toString')).toBe('connect postgres://admin:[secret:credential]@db.example.com/x now toString')
    expect(scrub('https://u:p%40ss@h.example.com and https:\\/\\/u:pw12@h')).toBe(
      'https://u:[secret:credential]@h.example.com and https:\\/\\/u:[secret:credential]@h',
    )
    expect(scrub('http://localhost:8080/path and mailto:a@b.c')).toBe('http://localhost:8080/path and mailto:a@b.c')
  })

  it('replaces a PEM private key, whole, escaped newlines included, and a truncated one', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA7vbq\nabc+/=\n-----END RSA PRIVATE KEY-----'
    expect(scrub(`before\n${pem}\nafter`)).toBe('before\n[secret:private_key]\nafter')
    expect(scrub(JSON.stringify({ key: pem }))).toBe('{"key":"[secret:private_key]"}')
    expect(scrub(encodeURIComponent(pem))).toBe('[secret:private_key]')
    expect(scrub('-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkq\\nAbC')).toBe('[secret:private_key]')
  })

  it('reads a key joined into one line by spaces whole, and a truncated one to its blank line, string end or text end', () => {
    const joined = '-----BEGIN PRIVATE KEY----- MIIEvQIBADANBgkq AbCdEf== -----END PRIVATE KEY-----'
    expect(scrub(`key: ${joined} end`)).toBe('key: [secret:private_key] end')
    // Without the END line nothing marks where the key stops, so every space-joined line of it goes.
    expect(scrub('-----BEGIN PRIVATE KEY----- MIIEvQIBADANBgkq MIIEvQIBADANBgkq AbCdEf')).toBe('[secret:private_key]')
    expect(scrub('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq AbCdEf Cookie: sid=a1b2c3d4e5')).toBe('[secret:private_key]')
    expect(scrub('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq AbCdEf\n\nThanks, Ann')).toBe('[secret:private_key]\n\nThanks, Ann')
    expect(scrub(JSON.stringify({ key: '-----BEGIN PRIVATE KEY-----\nMIIEvQ AbCdEf', next: 'kept' }))).toBe('{"key":"[secret:private_key]","next":"kept"}')
    expect(scrub(JSON.stringify(JSON.stringify({ key: '-----BEGIN PRIVATE KEY-----\nMIIEvQ AbCdEf', next: 'kept' })))).toBe(
      '"{\\"key\\":\\"[secret:private_key]\\",\\"next\\":\\"kept\\"}"',
    )
    // A quote inside the text is not the end unless it closes the string the key opened in, so a header the key
    // swallowed can't leave its value behind.
    const digest = 'Authorization: Digest username="a", response="Zq9w0rd"'
    expect(scrub(`-----BEGIN PRIVATE KEY-----\nMIIEvQ ${digest}`)).toBe('[secret:private_key]')
    expect(scrub(JSON.stringify({ key: `-----BEGIN PRIVATE KEY-----\nMIIEvQ ${digest}`, next: 'kept' }))).toBe(
      '{"key":"[secret:private_key]","next":"kept"}',
    )
    // The next block starts where this one stops, so its header lines don't hide its body.
    const encrypted = '-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0A1B\n\nMIIEpAIBAAKCAQEA'
    expect(scrub(`-----BEGIN RSA PRIVATE KEY-----\\nMIIEvQ\n${encrypted}`)).toBe('[secret:private_key][secret:private_key]')
    // A token on the next line with `-----` inside (base64url) goes with the key, tail included.
    expect(scrub(`-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\n${k('eyJ', 'hbGci.eyJzdWIi.c2ln-----.-----bmF0dXJl')} end`)).toBe('[secret:private_key]')
    // In a form body the space is `+`, and the field ends at `&`.
    expect(scrub('b=-----BEGIN+PRIVATE+KEY-----%0AMIIEvQIBADANBgkq+AbCdEf&c=kept')).toBe('b=[secret:private_key]&c=kept')
  })

  // One CRLF is one line end, not a blank line: a key cut short keeps no line of its body behind.
  it('reads a truncated key with CRLF line ends whole, raw and JSON-escaped, PEM and PGP', () => {
    const lines = ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'BKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj', 'AbCdEf0123456789']
    const pem = ['-----BEGIN RSA PRIVATE KEY-----', ...lines].join('\r\n')
    expect(scrub(pem)).toBe('[secret:private_key]')
    expect(scrub(`${pem}\r\n`)).toBe('[secret:private_key]')
    expect(scrub(pem.replaceAll('\r\n', '\\r\\n'))).toBe('[secret:private_key]')
    expect(scrub(JSON.stringify({ key: pem, next: 'kept' }))).toBe('{"key":"[secret:private_key]","next":"kept"}')
    const encrypted = ['-----BEGIN RSA PRIVATE KEY-----', 'Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,0A1B', '', ...lines].join('\r\n')
    expect(scrub(encrypted)).toBe('[secret:private_key]')
    const pgp = ['-----BEGIN PGP PRIVATE KEY BLOCK-----', 'Version: GnuPG v2', '', 'lQOYBGP1234567890abcdef', ...lines].join('\r\n')
    expect(scrub(pgp)).toBe('[secret:private_key]')
    expect(scrub(pgp.replaceAll('\r\n', '\\r\\n'))).toBe('[secret:private_key]')
    expect(scrub(JSON.stringify(pgp))).toBe('"[secret:private_key]"')
    // A blank line still ends it.
    expect(scrub(`${pem}\r\n\r\nThanks, Ann`)).toBe('[secret:private_key]\r\n\r\nThanks, Ann')
  })

  it('replaces an encrypted PEM and a PGP key block, their header lines and a truncated body included', () => {
    const encrypted = '-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\nMIIEpAIBAAKCAQEA7vbq1234567890'
    expect(scrub(`${encrypted}\n-----END RSA PRIVATE KEY-----`)).toBe('[secret:private_key]')
    expect(scrub(encrypted)).toBe('[secret:private_key]')
    expect(scrub(JSON.stringify(encrypted))).toBe('"[secret:private_key]"')
    expect(scrub('-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG v2\n\nlQOYBGP1234567890abcdef')).toBe('[secret:private_key]')
  })

  it('finds a secret right after a JSON escape, a percent-encoding or a + (the left edge is clean there)', () => {
    const lines = `keys:\n${GHP}\n${ANT}\n${JWT}\n${AKIA}`
    expect(scrub(JSON.stringify({ content: lines }))).toBe(
      '{"content":"keys:\\n[secret:api_key]\\n[secret:anthropic]\\n[secret:jwt]\\n[secret:api_key]"}',
    )
    for (const before of ['\\t', '\\"', '\\/', '\\u0020', '%3D', '%26', '%2F', '%20', '+']) {
      expect(scrub(`x${before}${GHP} y`), before).toBe(`x${before}[secret:api_key] y`)
    }
    expect(scrub(`next=%2Fcb%3Fjwt%3D${JWT}%26key%3D${ANT}`)).toBe('next=%2Fcb%3Fjwt%3D[secret:jwt]%26key%3D[secret:anthropic]')
    expect(scrub('redirect_uri=https%3A%2F%2Fapp%2Fcb%3Fcode%3D4%2F0AfJohXnabcdefgh%26state%3DZm9vYmFyYmF6cXV4')).toBe(
      'redirect_uri=https%3A%2F%2Fapp%2Fcb%3Fcode%3D[secret:oauth]%26state%3D[secret:oauth]',
    )
    // An encoded delimiter inside a value is data: the whole value goes.
    expect(scrub('password=p%26ss%20word%22x&next=1')).toBe('password=[secret:credential]&next=1')
    expect(scrub('{"password":"a%22b"}')).toBe('{"password":"[secret:credential]"}')
    expect(scrub(encodeURIComponent('{"code":"ACCESS_DENIED"} {"client_id":"x"}'))).toBe(encodeURIComponent('{"code":"ACCESS_DENIED"} {"client_id":"x"}'))
    expect(scrub(encodeURIComponent(encodeURIComponent(`password=hunter2&key=${GHP}`)))).toBe(
      'password%253D[secret:credential]%2526key%253D[secret:api_key]',
    )
  })

  it('finds every one of a run of glued secrets, so scrubbing twice changes nothing', () => {
    const aiza = (c: string) => k('AI', 'za', c.repeat(35))
    const glued = ['A', 'B', 'C', 'D', 'E', 'F'].map(aiza).join('')
    const once = scrub(glued)
    expect(once).toBe('[secret:api_key]'.repeat(6))
    expect(scrub(once)).toBe(once)
    expect(scrub(`${AKIA}${JWT}`)).toBe('[secret:api_key][secret:jwt]')
    // What a match passes over before its hit is read by the first scrub: a key glued into a credential name (its value
    // quoted, bare or already a marker), and a `Basic` value a form body's `+` joined to a URL credential's scheme.
    const passedOver: [text: string, once: string][] = [
      ['shpat_xoxb-authorization:"Basic ', 'shpat_[secret:api_key]:"[secret:bearer]'],
      ['sk-xoxb-Authorization: Bearer aA-.A~_a', 'sk-[secret:api_key]: [secret:bearer]'],
      ['sk-xoxb-Authorization: [secret:bearer]', 'sk-[secret:api_key]: [secret:bearer]'],
      [`x-${k('gh', 'p_', 'A'.repeat(24))}-token: abc123x`, 'x-[secret:api_key]-token: [secret:credential]'],
      ['a=1&b=%5Cauthorization%3A%22Basic+connect+redis%3A%2F%2F%3Aa-%2B~a-~*%40db.example.com%2Fx+now', 'a=1&b=%5Cauthorization%3A%22[secret:bearer]%3A%2F%2F%3A[secret:credential]%40db.example.com%2Fx+now'],
      ['a=1&b=eyJ--00.A0_0.authorization%3A%22Basic+connect+redis%3A%2F%2F%3A%2B!0*%24*-.%40db.example.com%2Fx+now', 'a=1&b=[secret:jwt]%3A%22[secret:bearer]%3A%2F%2F%3A[secret:credential]%40db.example.com%2Fx+now'],
      ['a=1&b=_authorization%3A%22Basic+connect+https%3A%2F%2Fu%3AA0..*0_-%40db.example.com%2Fx+now', 'a=1&b=_authorization%3A%22[secret:bearer]%3A%2F%2Fu%3A[secret:credential]%40db.example.com%2Fx+now'],
    ]
    for (const [text, expected] of passedOver) {
      const once2 = scrub(text)
      expect(once2, text).toBe(expected)
      expect(scrub(once2), text).toBe(once2)
    }
  })

  it('replaces an exact known value, raw, percent-encoded, form-encoded or JSON-escaped, wherever it appears', () => {
    const known = ['hunter2-hunter2/ab+c']
    expect(scrub('login hunter2-hunter2/ab+c ok hunter2-hunter2/ab+c', known)).toBe('login [secret:known] ok [secret:known]')
    expect(scrub('?pw=hunter2-hunter2%2Fab%2Bc', known)).toBe('?pw=[secret:known]')
    expect(scrub('?pw=hunter2-hunter2%2fab%2bc', known)).toBe('?pw=[secret:known]')
    const quoted = ['se"cret\\back slash']
    expect(scrub(JSON.stringify({ v: quoted[0] }), quoted)).toBe('{"v":"[secret:known]"}')
    expect(scrub(JSON.stringify(JSON.stringify({ v: quoted[0] })), quoted)).toBe('"{\\"v\\":\\"[secret:known]\\"}"')
    expect(scrub('q=a+b+c+d+e+f+g+h', ['a b c d e f g h'])).toBe('q=[secret:known]')
  })

  it('takes the longest known value first and ignores values shorter than 8 characters', () => {
    expect(scrub('abcdefghij and abcdefgh', ['abcdefgh', 'abcdefghij'])).toBe('[secret:known] and [secret:known]')
    expect(scrub('a short secret1 stays', ['secret1', ''])).toBe('a short secret1 stays')
  })

  it('replaces a known value whose first characters a stray `%X` would decode away', () => {
    expect(scrub('label %0cGstbGYtX3df here', ['cGstbGYtX3df'])).toBe('label %0[secret:known] here')
  })

  // A truncated key opened after `\"` ends at the next `\"`, here inside the known value: its tail would stay, and no
  // later scrub would see the whole value again.
  it('takes the rest of a known value that another secret stops inside, in text and in a form body', () => {
    const known = ['K#!0_"!+']
    const text = '\\"-----BEGIN PRIVATE KEY-----\\nAA0+ K#!0_\\"!+ twice: K#!0_\\"!+'
    const cases: [input: string, once: string][] = [
      [text, '\\"[secret:private_key] twice: [secret:known]'],
      [`a=1&b=${encodeURIComponent(text).replaceAll('%20', '+')}`, 'a=1&b=%5C%22[secret:private_key]+twice%3A+[secret:known]'],
      ['password=abcK#!0_\\"!+ x', 'password=[secret:credential] x'],
    ]
    for (const [input, expected] of cases) {
      const once = scrub(input, known)
      expect(once, input).toBe(expected)
      expect(scrub(once, known), input).toBe(once)
    }
  })

  it('replaces a known value cut short at the end, from 8 of its characters, even inside a split escape', () => {
    const known = ['hunter2-hunter2/ab+c']
    expect(scrub('error: login hunter2-h', known)).toBe('error: login [secret:known]')
    expect(scrub('?pw=hunter2-hunter2%2', known)).toBe('?pw=[secret:known]')
    expect(scrub('error: login hunter2', known)).toBe('error: login hunter2')
    // JSON-escaped and cut inside its last `\\` after a `%`: the raw value matches its start in the text as written,
    // and the lone backslash left must go with it.
    const splitEscapes: [value: string, lead: string][] = [['K#$ -A \\\\', '%3D'], ['K#$00-$\\\\', '%3D'], ['K#$_ ^0\\\\', '%20']]
    for (const [value, lead] of splitEscapes) {
      const once = scrub(`${lead}${JSON.stringify(value).slice(1, 11)}`, [value])
      expect(once, value).toBe(`${lead}[secret:known]`)
      expect(scrub(once, [value]), value).toBe(once)
    }
  })
})

// A real name for each credential word, written here rather than read from the scrubber, so a word dropped there fails.
const CREDENTIAL_EXAMPLES: Record<string, string> = {
  token: 'auth_token', secret: 'webhook_secret', password: 'db_password', passwd: 'passwd', passphrase: 'key_passphrase',
  credential: 'gcp_credential', credentials: 'credentials', apikey: 'x-api-key', privatekey: 'private_key', secretkey: 'secret_key',
  secretaccesskey: 'aws_secret_access_key', signingkey: 'signing_key', encryptionkey: 'encryption_key', masterkey: 'master_key',
  sessionkey: 'session_key', sessionid: 'JSESSIONID', sessid: 'PHPSESSID',
}
const OAUTH_EXAMPLES = ['access_token', 'refresh_token', 'id_token', 'client_secret', 'code_verifier']

describe('every credential name', () => {
  it('has a real example for each word the scrubber lists, and lists each word with an example', () => {
    expect([...CREDENTIAL_WORDS].sort()).toEqual(Object.keys(CREDENTIAL_EXAMPLES).sort())
    expect([...OAUTH_NAMES].sort()).toEqual(OAUTH_EXAMPLES.map((n) => n.replaceAll('_', '')).sort())
  })

  const SPELLINGS = [(n: string) => n, (n: string) => n.toUpperCase(), (n: string) => n.replace(/[_-]([a-z])/g, (_m, c: string) => c.toUpperCase())]
  it.each(Object.entries(CREDENTIAL_EXAMPLES))('%s (%s): a value after the name goes, in text and in an object', (_word, example) => {
    for (const name of SPELLINGS.map((spell) => spell(example))) {
      expect(scrub(`${name}=Zq9wValue`), name).toBe(`${name}=[secret:credential]`)
      expect(scrub(`{"${name}":"Zq9wValue"}`), name).toBe(`{"${name}":"[secret:credential]"}`)
      expect(scrub(`${name}: Zq9w-Value-1`), name).toBe(`${name}: [secret:credential]`)
      expect(scrubDeep({ [name]: 'Zq9wValue' }, []), name).toEqual({ [name]: '[secret:credential]' })
      expect(scrubDeep([{ name, value: 'Zq9wValue' }], []), name).toEqual([{ name, value: '[secret:credential]' }])
    }
  })

  it.each(OAUTH_EXAMPLES)('%s: an OAuth value goes, in text and in an object', (example) => {
    for (const name of SPELLINGS.map((spell) => spell(example))) {
      expect(scrub(`${name}=Zq9wValue`), name).toBe(`${name}=[secret:oauth]`)
      expect(scrubDeep({ [name]: 'Zq9wValue' }, []), name).toEqual({ [name]: '[secret:oauth]' })
    }
  })
})

describe('scrubSecrets: normal text is left alone', () => {
  it.each([
    'Hello, world. Your order #1042 shipped for $19.99 on 2026-12-08.',
    'ids r_01HXABCDEF and t_9f8e7d6c5b and chat c_123',
    'turn 3f2504e0-4f89-41d3-9a1f-0c95a8e7b2d1 started',
    'commit 4b825dc642cb6eb9a060e54bf8d69288fbee4904 (short 4b825dc)',
    'https://shop.example.com/products/blue-shirt?variant=123&page=2#reviews',
    'https://shop.example.com/search?q=50%25%20off&sort=price',
    'const code = 200; const state = open; if (code=== 200) {}',
    'GET /orders?code=200&state=open&limit=50',
    'The order state=pending. Then code=200!',
    'the task-force asked risk-adjusted questions about a desk-lamp-with-a-very-long-name',
    'Basic plan includes Bearer of bad news? Authorization: required',
    'This is a Bearer token explanation and a Basic information page',
    'file.name.ext and v1.2.3 and www.example.co.uk and a.b.c',
    'promo_code=SUMMER2026 zip-code=90210 barcode=1234567890123',
    'eyJ is how base64 of {" starts, not a token',
    'skip-this-step-because-it-is-fine and ask-me-anything-about-the-whole-system',
    'AKIA is a prefix and AIza too, sk- and ghp_ and xoxb- alone',
    '-----BEGIN CERTIFICATE-----\nMIIDdzCCAl+gAwIBAgIE\n-----END CERTIFICATE-----',
    'a [secret:known] marker already in the text, and [secret:',
  ])('leaves %j unchanged', (text) => {
    expect(scrub(text)).toBe(text)
  })

  it('is the identity on the empty string and without secrets', () => {
    expect(scrub('')).toBe('')
    expect(scrub('plain', ['short'])).toBe('plain')
  })
})

describe('scrubDeep', () => {
  it('scrubs every string in arrays and objects, keeping keys and non-string values', () => {
    const input = {
      'ghp_keyname': 1,
      list: ['Authorization: Bearer abcDEF123456xyz', 7, null, true, [ANT]],
      nested: { ok: 'fine', n: 3.5, undef: undefined },
    }
    expect(scrubDeep(input, [])).toEqual({
      'ghp_keyname': 1,
      list: ['Authorization: [secret:bearer]', 7, null, true, ['[secret:anthropic]']],
      nested: { ok: 'fine', n: 3.5, undef: undefined },
    })
  })

  it('replaces a field named like a credential whole, in any case or spelling', () => {
    const input = {
      headers: { Authorization: 'Basic dXNlcjpwYXNzd29yZA==', 'cf-aig-authorization': 'Bearer short12345', Cookie: 'a=b', 'X-Api-Key': 'k1' },
      body: {
        access_token: 'ya29.a0AfH6SMB_secret',
        refreshToken: '1//0gAbCdEf_secret',
        CLIENT_SECRET: 'my-client-secret',
        code_verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
        id_token: 'opaque.id.token',
        code: '4/0AfJohXn_abcd',
        state: 'Zm9vYmFyYmF6',
      },
      db: { password: 12345678, credentials: { user: 'a', pass: 'b' }, apiKey: ['x'] },
    }
    expect(scrubDeep(input, [])).toEqual({
      headers: { Authorization: '[secret:bearer]', 'cf-aig-authorization': '[secret:bearer]', Cookie: '[secret:cookie]', 'X-Api-Key': '[secret:credential]' },
      body: {
        access_token: '[secret:oauth]',
        refreshToken: '[secret:oauth]',
        CLIENT_SECRET: '[secret:oauth]',
        code_verifier: '[secret:oauth]',
        id_token: '[secret:oauth]',
        code: '[secret:oauth]',
        state: '[secret:oauth]',
      },
      db: { password: '[secret:credential]', credentials: '[secret:credential]', apiKey: '[secret:credential]' },
    })
  })

  it('replaces a credential in a header pair or a {name, value} entry', () => {
    expect(scrubDeep([['authorization', 'Bearer x'], ['accept', 'json']], [])).toEqual([['authorization', '[secret:bearer]'], ['accept', 'json']])
    expect(scrubDeep([{ name: 'X-Api-Key', value: 'abc' }, { key: 'password', value: 'pw' }, { name: 'Accept', value: 'json' }], [])).toEqual([
      { name: 'X-Api-Key', value: '[secret:credential]' },
      { key: 'password', value: '[secret:credential]' },
      { name: 'Accept', value: 'json' },
    ])
  })

  it('keeps business fields: counts, cursors, and code or state outside an OAuth context', () => {
    const input = {
      usage: { max_tokens: 1024, input_tokens: 12, tokens_used: 5, token_count: 3 },
      next_page_token: 'abc',
      error: { code: 'ACCESS_DENIED' },
      address: { state: 'California' },
      filter: { code: '200', state: 'open' },
    }
    expect(scrubDeep(input, [])).toEqual(input)
  })

  it('scrubs what JSON.stringify writes for a URL, a class instance, an Error with fields, a boxed string and a toJSON', () => {
    class Payload {
      token = 'abc'
      note = `key ${ANT}`
    }
    class HttpError extends Error {
      body = `{"token":"${GHP}"}`
    }
    const input = {
      url: new URL('https://app.example.com/cb?code=4/0AfJohXn_abc&access_token=ya29.secret'),
      payload: new Payload(),
      err: new HttpError('boom'),
      boxed: new String(GHP),
      custom: { toJSON: () => ({ password: 'pw', ok: 'fine' }) },
      date: new Date(0),
    }
    expect(scrubDeep(input, [])).toEqual({
      url: 'https://app.example.com/cb?code=[secret:oauth]&access_token=[secret:oauth]',
      payload: { token: '[secret:credential]', note: 'key [secret:anthropic]' },
      err: { body: '{"token":"[secret:credential]"}' },
      boxed: '[secret:api_key]',
      custom: { password: '[secret:credential]', ok: 'fine' },
      date: '1970-01-01T00:00:00.000Z',
    })
  })

  it('uses the known values on every string', () => {
    expect(scrubDeep({ a: ['my-store-password'] }, ['my-store-password'])).toEqual({ a: ['[secret:known]'] })
  })

  it('does not modify its input', () => {
    const input = { a: [ANT], password: 'pw' }
    scrubDeep(input, [])
    expect(input).toEqual({ a: [ANT], password: 'pw' })
  })

  it('returns non-container values as they are', () => {
    expect(scrubDeep(42, [])).toBe(42)
    expect(scrubDeep(null, [])).toBe(null)
    expect(scrubDeep(undefined, [])).toBe(undefined)
  })

  it('handles a cycle without throwing', () => {
    const a: Record<string, unknown> = { note: GHP }
    a.self = a
    const out = scrubDeep([a, a], []) as Record<string, unknown>[]
    // The same object twice is not a cycle; only an ancestor of itself is.
    expect(out[0]).toEqual({ note: '[secret:api_key]', self: '[circular]' })
    expect(out[1]).toEqual({ note: '[secret:api_key]', self: '[circular]' })
  })

  it('walks a shared object once, so a small value with 2^40 paths stays small', () => {
    let node: unknown = GHP
    for (let i = 0; i < 40; i++) node = { a: node, b: node }
    let out = scrubDeep(node, []) as Record<string, unknown>
    for (let i = 0; i < 39; i++) {
      expect(out.a).toBe(out.b)
      out = out.a as Record<string, unknown>
    }
    expect(out).toEqual({ a: '[secret:api_key]', b: '[secret:api_key]' })
  })

  it('replaces what is past the size limit with a marker', () => {
    const out = scrubDeep(Array.from({ length: 250_000 }, () => GHP), []) as string[]
    expect(out).toHaveLength(250_000)
    expect(out[0]).toBe('[secret:api_key]')
    expect(out.at(-1)).toBe('[too large]')
    expect(out.every((s) => s === '[secret:api_key]' || s === '[too large]')).toBe(true)
  })

  it('stops at a depth limit instead of overflowing the stack', () => {
    let deep: unknown = GHP
    for (let i = 0; i < 100_000; i++) deep = [deep]
    let out: unknown = scrubDeep(deep, [])
    let levels = 0
    while (Array.isArray(out)) {
      out = out[0]
      levels++
    }
    expect(out).toBe('[too deep]')
    expect(levels).toBeLessThan(100)
  })

  it('keeps a __proto__ key as data', () => {
    const input = JSON.parse(`{"__proto__":{"polluted":"${ANT}"}}`) as unknown
    const out = scrubDeep(input, []) as Record<string, unknown>
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.keys(out)).toEqual(['__proto__'])
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toEqual({ polluted: '[secret:anthropic]' })
  })

  it('does not throw on a getter or a toJSON that throws, or on a known value with a lone surrogate', () => {
    const boom = (): never => {
      throw new Error('nope')
    }
    expect(scrubDeep({ get boom(): string { return boom() } }, [])).toBe('[unreadable]')
    expect(scrubDeep({ toJSON: boom }, [])).toBe('[unreadable]')
    expect(scrubDeep({ a: 'x\uD800y1234567 here' }, ['x\uD800y1234567'])).toEqual({ a: '[secret:known] here' })
  })
})

// Shapes known to be slow for regex scanners, and the other ways a pattern could rescan: runs that start a pattern again and
// again, prefixes with a long tail that never completes, nested escapes and encodings.
const HOSTILE_UNITS = [
  '\\',
  '\\"',
  '\\n',
  '-----BEGIN PRIVATE KEY-----.',
  '-----BEGIN PRIVATE KEY-----\n',
  '-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n',
  // One pattern inside another's value: a BEGIN line where a block's header line (`name: value`) is read. Each block
  // must stop at the next one, not read through it to the end of the text.
  'x: -----BEGIN PRIVATE KEY-----\n\n',
  'x: -----BEGIN PRIVATE KEY-----\\n\\n',
  'x: -----BEGIN PRIVATE KEY-----\r\n\r\n',
  'Comment: -----BEGIN PGP PRIVATE KEY BLOCK-----\n\n',
  '"code":"',
  '\\"access_token\\":\\"',
  '{"state":"',
  'eyJ',
  'eyJaaaa_',
  'eyJa.',
  'sk-',
  'sk-aaaa-',
  'Bearer ',
  'Bearer aaaaaaaaaaaaaaaaaaaaaa-',
  'a=b&',
  'code=',
  '%3D',
  '%25',
  'https://a:',
  'authorization: ',
  'password: ',
  // A credential name taken, its own letters read again for a glued key.
  'x-sk-aaaa-xoxb-aaaaaaaa-eyJa.b-token=v ',
  'Cookie: a',
  'aaaa-',
  'A',
  'ya29.',
  '1//0',
  'xoxb-',
  'known-value-123',
]
const KNOWN = ['known-value-123', 'another known value']
const hostile = (unit: string, n: number): string => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)

// Every name a value is read after, built from the scrubber's own lists so a name added there is covered here, in every
// way a name meets its value, repeated with nothing between: each repeat is a name whose value runs into the next.
const VALUE_NAMES = [
  ...CREDENTIAL_WORDS, ...OAUTH_NAMES, 'pass', 'authorization', 'Proxy-Authorization', 'cookie', 'Set-Cookie', 'x-api-key', 'code', 'state',
]
const NAME_FORMS = [
  (n: string) => `${n}:`, (n: string) => `${n}=`, (n: string) => `${n}: `, (n: string) => `${n} = `, (n: string) => `--${n}=`,
  (n: string) => `[${n}]=`, (n: string) => `"${n}":`, (n: string) => `'${n}':`, (n: string) => `\\"${n}\\":`, (n: string) => `"${n}":"`,
  (n: string) => `${n}:"`, (n: string) => `?${n}=a&`, (n: string) => `{"${n}":"a",`,
]
// Every prefix a pattern starts on, repeated, and each with a tail that almost completes it.
const ENTRY_POINTS = [
  'sk-', 'sk-proj-', 'sk-ant-', 'pk-lf-', 'ghp_', 'github_pat_', 'xoxb-', 'xapp-', 'shpat_', 'AKIA', 'AIza', 'sk_live_', 'whsec_',
  'ya29.', '1//0', '1\\/\\/0', 'GOCSPX-', 'eyJ', 'eyJa.eyJa.', '-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----', 'https://a:',
  'postgres://u:p', 'Bearer ', 'Basic ', 'Digest a="', '-u ', '-u a:', '--user=', '%3D', '%25', '[secret:', '[secret:oauth]',
]
// A backslash run beside each JSON key form, in each quoting: a key pattern tried at every backslash rescans the run.
const backslashForms = (n: string): [string, (size: number) => string][] =>
  ['"', "'", '\\"'].flatMap((q): [string, (size: number) => string][] => [
    [`{${q}${n}${q}:${q}a${q}, then a backslash run`, (size) => `{${q}${n}${q}:${q}a${q},x:1,${'\\'.repeat(size)}}`],
    [`a backslash run, then ${q}${n}${q}:`, (size) => `{${'\\'.repeat(size)}${q}${n}${q}:${q}a${q}}`],
    [`${q}${n}, a backslash run, then ${q}:`, (size) => `{${q}${n}${'\\'.repeat(size)}${q}:${q}a${q}}`],
  ])
const runOf = (unit: string): [string, (size: number) => string] => [`${JSON.stringify(unit)} repeated`, (size) => hostile(unit, size)]
const HOSTILE: [string, (size: number) => string][] = [
  ...HOSTILE_UNITS.map(runOf),
  ...VALUE_NAMES.flatMap((n) => NAME_FORMS.map((form) => runOf(form(n)))),
  ...ENTRY_POINTS.flatMap((p) => [runOf(p), runOf(`${p}aaaa`), runOf(`${p}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-`)]),
  ...VALUE_NAMES.flatMap(backslashForms),
]
// The ceiling for 100 KB of any input above. A linear scan takes a few milliseconds there; the quadratic shapes this
// list was built against took 3 to 5 s. The test timeout is the clock (vitest fails a synchronous test that overran it),
// with room for a CI runner several times slower than a laptop.
const CEILING_MS = 500

describe('scrubSecrets: linear time on hostile text', () => {
  // Ten times the text in ten times the ceiling: a quadratic scan with a small constant (a block that reads to the end
  // of the text from each BEGIN line took 150 ms at 100 KB and 20 s here) fits the smaller size.
  it.each(HOSTILE_UNITS)(
    'scrubs 1 MB of %j inside ten times the ceiling, and again to the same text',
    (unit) => {
      const text = hostile(unit, 1_000_000)
      const once = scrubSecrets(text, KNOWN)
      expect(scrubSecrets(once, KNOWN)).toBe(once)
    },
    10 * CEILING_MS,
  )

  it.each(HOSTILE)(
    'scrubs 100 KB of %s inside the ceiling, and again to the same text',
    (_label, make) => {
      const text = make(100_000)
      const once = scrubSecrets(text, KNOWN)
      expect(scrubSecrets(once, KNOWN)).toBe(once)
    },
    CEILING_MS,
  )

  // Known values of 600 and 2,000 characters of quotes and backslashes, whose escaped needles run to thousands: the work
  // per hit must not grow with a value's length (trying each start a needle's length back took 0.6 to 0.9 s on a laptop).
  const LONG_KNOWN = ['"\\'.repeat(300), '"\\'.repeat(1000)]
  it.each(['password=a&', 'pass=a&', '"pass":"a",'])(
    'scrubs 100 KB of %j with long known values inside the ceiling, and again to the same text',
    (unit) => {
      const once = scrubSecrets(hostile(unit, 100_000), LONG_KNOWN)
      expect(scrubSecrets(once, LONG_KNOWN)).toBe(once)
    },
    CEILING_MS,
  )

  // The time budget, in the deep tier (the clock is read nowhere else): twice the text takes about twice as long. Each
  // timed run scrubs 4 million characters (a short text many times), because workerd's clock moves in whole
  // milliseconds and only across I/O (so each run ends on a timer turn); at 2 million, one of several hundred inputs
  // read a noisy 3.6 on linear code. The old patterns took about 4 times as long on
  // twice the backslashes at this size.
  test.runIf(DEEP)('twice the hostile text takes about twice as long', async () => {
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0))
    const n = 2_000
    const repeats = 4_000_000 / n
    for (const [label, make] of HOSTILE) {
      const texts = new Map([n, 2 * n].map((size) => [size, make(size)]))
      const ratio = await doublingRatioAsync(async (size) => {
        const text = texts.get(size)!
        for (let r = 0; r < repeats; r++) scrubSecrets(text, KNOWN)
        await turn()
      }, n)
      expect(ratio, label).toBeLessThan(3)
    }
  }, 600_000)
})
