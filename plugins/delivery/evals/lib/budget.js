// evals/lib/budget.js — the spend controls. Every model call gets a cap passed to the CLI
// (--max-budget-usd): the smaller of the per-run cap left and what is left of the invocation's hard
// total. When nothing is left, no further call is started.
const EPS = 1e-9;

class Budget {
  constructor({ maxTotal, perRun }) {
    if (!(maxTotal > 0)) throw new Error('--max-total-usd is required and must be above 0');
    if (!(perRun > 0)) throw new Error('--budget-usd-per-run must be above 0');
    this.maxTotal = maxTotal;
    this.perRun = perRun;
    this.spent = 0;
    this.runs = new Map();
  }
  remaining() { return Math.max(0, this.maxTotal - this.spent); }
  runSpent(key) { return this.runs.get(key) || 0; }
  // the cap for the next call of run `key`, or 0 when it must not start
  nextCap(key) {
    const cap = Math.min(this.perRun - this.runSpent(key), this.remaining());
    return cap > 0.005 ? Math.round(cap * 1e6) / 1e6 : 0;
  }
  record(key, cost) {
    const c = Number(cost) || 0;
    this.spent += c;
    this.runs.set(key, this.runSpent(key) + c);
  }
  exhausted() { return this.remaining() <= EPS || this.nextCap('') <= 0; }
}

module.exports = { Budget };
