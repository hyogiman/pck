"use strict";

const { MODEL_ROUTES } = require("./ai-v2-core");
const SOL_PRICE = Object.freeze({
  model: MODEL_ROUTES.speaking,
  inputUsdPerMillion: 2, cachedInputUsdPerMillion: 0.10, outputUsdPerMillion: 10
});

// Keep original counters intact for Diary and older clients. The parallel
// counters isolate Sol tokens on days when both releases generated output.
function solCounters(prefix, usage, increment) {
  return Object.fromEntries(["inputTokens", "cachedInputTokens", "outputTokens"].map(key => [
    prefix + "Sol" + key[0].toUpperCase() + key.slice(1), increment(Number(usage[key] || 0))
  ]));
}

function cost(usage, price) {
  const input = Math.max(0, Number(usage.inputTokens) || 0);
  const cached = Math.min(input, Math.max(0, Number(usage.cachedInputTokens) || 0));
  return ((input - cached) * price.inputUsdPerMillion + cached * price.cachedInputUsdPerMillion +
    Math.max(0, Number(usage.outputTokens) || 0) * price.outputUsdPerMillion) / 1e6;
}

function splitCost(data, prefix, totals, previous) {
  const sol = {}, old = {};
  for (const key of ["inputTokens", "outputTokens", "cachedInputTokens"]) {
    const total = Math.max(0, Number(totals[key]) || 0);
    sol[key] = Math.min(total, Math.max(0, Number(data[prefix + "Sol" + key[0].toUpperCase() + key.slice(1)]) || 0));
    old[key] = total - sol[key];
  }
  return cost(sol, SOL_PRICE) + cost(old, previous);
}
module.exports = { SOL_PRICE, solCounters, splitCost, cost };
