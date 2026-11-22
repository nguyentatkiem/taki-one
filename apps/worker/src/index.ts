/** Dùng cho kiểm thử: nạp đủ handler rồi chạy worker một lượt. */
import './handlers/core';
import './handlers/g1';
import './handlers/g2';
import './handlers/g3';
import './handlers/g4';
import './handlers/g5';
import './handlers/g6';
export { runWorker } from './loop';
export { handlers, tickers, registerHandler, registerTicker } from './registry';
