import { errorMessage } from './config';
import { log } from './log';
import { runServerWithProfile } from './server';

runServerWithProfile('codex', 'json').catch((err) => {
  log.error('Server error', errorMessage(err));
  process.exit(1);
});
