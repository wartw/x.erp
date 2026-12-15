// Decrypt an x.erp off-site backup (.xbk) into a plain database file, without a running server.
// Usage: node tools/backup-decrypt.mjs <backup.xbk> <output.db>
// The passphrase is read from XERP_BACKUP_PASSPHRASE, or asked for on the terminal.
// The output can then be restored in Settings > Data (restore from file), or used as erp.db directly.
import { createRequire } from 'node:module';
import readline from 'node:readline';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { decryptFile, isEncrypted } = require('../src/backup-offsite.js');
const [src, dst] = process.argv.slice(2);
if (!src || !dst) { console.error('Usage: node tools/backup-decrypt.mjs <backup.xbk> <output.db>'); process.exit(2); }
if (fs.existsSync(dst)) { console.error('Output file already exists: ' + dst); process.exit(2); }
if (!isEncrypted(src)) { console.error('Not an encrypted x.erp backup (it may already be a plain .db file): ' + src); process.exit(2); }
const ask = () => new Promise(resolve => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  rl._writeToOutput = s => { if (/Passphrase/.test(s)) rl.output.write(s); };
  rl.question('Passphrase: ', a => { rl.close(); process.stderr.write('\n'); resolve(a); });
});
const pass = process.env.XERP_BACKUP_PASSPHRASE || await ask();
try { await decryptFile(src, dst, pass); console.log('Decrypted to ' + dst); }
catch (e) { console.error(e.message === '备份密码错误或文件已损坏' ? 'Wrong passphrase or damaged file' : e.message); process.exit(1); }
