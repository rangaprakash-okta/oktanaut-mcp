import { errorMessage } from './config';
import { log } from './log';
import { createServerApp, startServerApp } from './server-bootstrap';

export async function runServer() {
  const app = createServerApp();
  await startServerApp(app);
}

export async function runServerWithProfile(
  clientProfile: 'claude' | 'codex' | 'generic',
  outputMode: 'pretty' | 'json',
) {
  process.env.OKTANAUT_CLIENT_PROFILE ??= clientProfile;
  process.env.OKTANAUT_OUTPUT_MODE ??= outputMode;
  await runServer();
}

if (import.meta.main) {
  runServer().catch(err => {
    log.error('Server error', errorMessage(err));
    process.exit(1);
  });
}
