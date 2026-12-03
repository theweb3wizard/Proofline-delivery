import { createHash } from 'node:crypto';

const expected = {
  'global:create_market': '67e261ebc8bcfbfe',
  'global:settle_market': 'c1995fd8a60690d9',
  'global:initialize_market': '2323bdc19b30aacb',
  'global:resolve_market': '9b1750ad2e4a17ef',
};
let failed = false;
for (const [preimage, expectedHex] of Object.entries(expected)) {
  const actual = createHash('sha256').update(preimage).digest().subarray(0, 8).toString('hex');
  const ok = actual === expectedHex;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${preimage}: ${actual}`);
  if (!ok) failed = true;
}
process.exitCode = failed ? 1 : 0;
