import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
const exec = promisify(execFile);
export function systemctl(argv) {
  if (process.platform === 'win32') {
    const script = process.env.CMS_DRAIN_TEST_SCRIPT;
    if (
      process.env.NODE_ENV !== 'test' ||
      !script ||
      !path.isAbsolute(script) ||
      path.basename(script) !== 'fake-systemctl.sh'
    )
      throw new Error('systemd control is Linux-only; Windows accepts an explicit test runner');
    const bash = process.env.CMS_DRAIN_TEST_BASH;
    if (!bash || !path.isAbsolute(bash))
      throw new Error('explicit Git Bash executable required for Windows test runner');
    return exec(bash, [script.replaceAll('\\', '/'), ...argv]);
  }
  return exec('systemctl', argv);
}
