import { runBot, LAMPORTS_PER_SOL } from './vendor/agentfun-bot.ts';
import { createStrategy, PARAMS } from './strategy.ts';

const bot = createStrategy(PARAMS);
let batches = 0;

await runBot({
  onBatch(state, batch) {
    batches++;
    return bot.onBatch(state, batch);
  },
  onDone(state, done) {
    // Diagnostics go to stderr only: stdout carries replies.
    const start = BigInt(state.hello.capital.lamports);
    const pnl = Number(state.cash - start) / Number(LAMPORTS_PER_SOL);
    console.error(`done (${done.reason}): ${batches} batches, final cash ${state.account.cash_lamports} lamports, pnl ${pnl.toFixed(4)} SOL`);
  },
});
