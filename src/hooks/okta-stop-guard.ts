import { evaluateOktaStopGuard } from './okta-hook-policy';

interface StopHookInput {
  session_id?: string;
  last_assistant_message?: string;
}

async function readStdin(): Promise<string> {
  return await new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

const rawInput = await readStdin();
let input: StopHookInput = {};
try {
  input = rawInput.trim() ? JSON.parse(rawInput) as StopHookInput : {};
} catch {
  process.stdout.write('{"decision":"approve"}\n');
  process.exit(0);
}
const result = evaluateOktaStopGuard({
  lastAssistantMessage: input.last_assistant_message,
});

process.stdout.write(`${JSON.stringify(
  result.decision === 'approve'
    ? { decision: 'approve' }
    : { decision: 'block', reason: result.reason, systemMessage: result.reason },
)}\n`);
process.exit(0);
