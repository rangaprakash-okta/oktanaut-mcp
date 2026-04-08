import { errorMessage } from './config';
import { log } from './log';
import { runServerWithProfile } from './server';

runServerWithProfile('generic', 'json').catch((err) => {
  log.error('Server error', errorMessage(err));
  process.exit(1);
});
