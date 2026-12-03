const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../dist/index.js');

const feedId = '0x' + 'ab'.repeat(32);
const validDraft = () => ({
  pair: 'SOL/USD', feedId, comparison: 'gte', thresholdUsd: '200.00',
  targetSlot: 1000, maxSettlementSlot: 1120, maxAgeSlots: 50, minFeedSamples: 1,
});

test('compiles a valid rule to normalized, integer-only threshold fields', () => {
  const rule = core.compileRule(validDraft());
  assert.equal(rule.feedId, feedId);
  assert.equal(rule.thresholdE8, '20000000000');
  assert.equal(rule.version, 1);
});

test('rejects malformed feed IDs and over-precision thresholds', () => {
  const draft = validDraft();
  draft.feedId = '0x1234';
  draft.thresholdUsd = '200.000000001';
  const issues = core.validateRule(draft);
  assert.ok(issues.some(x => x.field === 'feedId'));
  assert.ok(issues.some(x => x.field === 'thresholdUsd'));
});

test('rejects inverted and excessively long settlement windows', () => {
  const draft = validDraft();
  draft.maxSettlementSlot = 999;
  assert.ok(core.validateRule(draft).some(x => x.field === 'maxSettlementSlot'));
  draft.maxSettlementSlot = 2000;
  assert.ok(core.validateRule(draft).some(x => x.field === 'maxSettlementSlot'));
});

test('uses stable canonical serialization', () => {
  const rule = core.compileRule(validDraft());
  const encoded = core.canonicalRuleString(rule);
  assert.ok(encoded.indexOf('"feedId"') < encoded.indexOf('"thresholdE8"'));
  assert.equal(core.formatE8(rule.thresholdE8), '200');
});

test('question is generated from the structured rule, not user-authored prose', () => {
  const rule = core.compileRule(validDraft());
  assert.equal(rule.title, 'Will SOL/USD be at or above $200 when this market is settled using an eligible oracle quote?');
});

test('rejects the all-zero placeholder feed ID', () => {
  const draft = validDraft();
  draft.feedId = '0x' + '00'.repeat(32);
  assert.ok(core.validateRule(draft).some(x => x.field === 'feedId'));
  assert.throws(() => core.normalizeFeedId(draft.feedId));
});
