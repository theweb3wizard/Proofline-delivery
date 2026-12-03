const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../dist/index.js');
const feedId = '0x' + 'cd'.repeat(32);
const rule = core.compileRule({
  pair: 'SOL/USD', feedId, comparison: 'gte',
  thresholdUsd: '200', targetSlot: 1000, maxSettlementSlot: 1100,
  maxAgeSlots: 20, minFeedSamples: 1,
});
const obs = (overrides = {}) => ({
  feedId, signedSlot: 1001, currentSlot: 1002,
  valueE18: core.oracleValueToE18('204.82'), minFeedSamples: 1, ...overrides,
});

test('settles YES when verified fixed-point price meets threshold', () => {
  assert.equal(core.evaluateObservation(rule, obs()).outcome, 'yes');
});

test('settles NO when verified fixed-point price is below threshold', () => {
  assert.equal(core.evaluateObservation(rule, obs({ valueE18: core.oracleValueToE18('199.99') })).outcome, 'no');
});

test('rejects a different feed', () => {
  assert.throws(() => core.evaluateObservation(rule, obs({ feedId: '0x' + 'ef'.repeat(32) })), e => e.code === 'FEED_MISMATCH');
});

test('rejects a pre-target quote', () => {
  assert.throws(() => core.evaluateObservation(rule, obs({ signedSlot: 999 })), e => e.code === 'QUOTE_BEFORE_TARGET');
});

test('rejects a quote outside the settlement window', () => {
  assert.throws(() => core.evaluateObservation(rule, obs({ signedSlot: 1101, currentSlot: 1102 })), e => e.code === 'QUOTE_AFTER_WINDOW');
});

test('rejects stale and under-sampled quotes', () => {
  assert.throws(() => core.evaluateObservation(rule, obs({ signedSlot: 1000, currentSlot: 1021 })), e => e.code === 'STALE_QUOTE');
  assert.throws(() => core.evaluateObservation(rule, obs({ minFeedSamples: 0 })), e => e.code === 'INSUFFICIENT_SAMPLES');
});

test('rejects future-dated quotes', () => {
  assert.throws(() => core.evaluateObservation(rule, obs({ signedSlot: 1003, currentSlot: 1002 })), e => e.code === 'QUOTE_FROM_FUTURE');
});

test('supports less-than-or-equal rules without floating-point comparison', () => {
  const lteRule = core.compileRule({
    pair: 'SOL/USD', feedId, comparison: 'lte', thresholdUsd: '175.50',
    targetSlot: 1000, maxSettlementSlot: 1100, maxAgeSlots: 20, minFeedSamples: 1,
  });
  assert.equal(core.evaluateObservation(lteRule, obs({ valueE18: core.oracleValueToE18('175.50') })).outcome, 'yes');
  assert.equal(core.evaluateObservation(lteRule, obs({ valueE18: core.oracleValueToE18('175.51') })).outcome, 'no');
});
