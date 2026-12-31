'use strict';

// x.erp Windows 安装器：保留数据恢复管理员密码（纯本机离线 CLI，零远程接口）
// 仅在停服后由安装器以本机 Windows 管理员权限调用，密码仅通过 stdin 传入，严禁通过命令行参数传密或写入日志。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

let parseMinPwdLen;
try {
  ({ parseMinPwdLen } = require('./security-config.js'));
} catch {
  ({ parseMinPwdLen } = require('../src/security-config.js'));
}

let ledgerPaths;
try {
  ledgerPaths = require('./ledger-paths.js');
} catch {
  ledgerPaths = require('../src/ledger-paths.js');
}

const MAINT_USERNAME = '__maintenance__';
// Fork: ledger-paths.js is shared with the server (whose pages translate at run time) and answers in Simplified Chinese.
// Everything this script prints ends up in the installer, so its reasons are turned into Traditional here.
const REASON_TW = [
  ['\u76ee\u6807\u8def\u5f84\u4e3a\u7a7a', '路徑是空的'], ['\u6388\u6743\u6839\u76ee\u5f55\u4e3a\u7a7a', '資料夾是空的'],
  ['\u771f\u5b9e\u8def\u5f84\u901a\u8fc7\u7b26\u53f7\u94fe\u63a5\u6216\u91cd\u89e3\u6790\u70b9\u8d85\u51fa\u6388\u6743\u6570\u636e\u76ee\u5f55\u6839\u76ee\u5f55', '實際位置經由連結指到 x.erp 的資料夾外'],
  ['\u8def\u5f84\u8d85\u51fa\u6388\u6743\u6570\u636e\u76ee\u5f55\u6839\u76ee\u5f55', '路徑不在 x.erp 的資料夾內'], ['\u65e0\u6cd5\u89e3\u6790\u771f\u5b9e\u8def\u5f84', '無法確認實際位置'],
  ['\u672a\u767b\u8bb0\u6570\u636e\u76ee\u5f55\uff0c\u62d2\u7edd\u4f7f\u7528\u9ed8\u8ba4\u8def\u5f84\u66ff\u4ee3', '沒有登記資料夾'], ['\u683c\u5f0f\u975e\u6cd5', '格式不正確'], ['\u7f16\u7801', '代碼'],
  ['\u6570\u636e\u5e93\u6587\u4ef6\u7b26\u53f7\u94fe\u63a5\u6307\u5411\u6388\u6743\u76ee\u5f55\u4e4b\u5916', '資料庫檔案連結到 x.erp 的資料夾外'], ['\u4e0d\u662f\u666e\u901a\u6587\u4ef6', '不是一般檔案'],
  ['\u6570\u636e\u5e93\u8def\u5f84\u6821\u9a8c\u5931\u8d25', '資料庫路徑檢查失敗'], ['\u6570\u636e\u5e93\u6587\u4ef6\u8bbf\u95ee\u5931\u8d25', '無法讀取資料庫檔案'], ['\u76ee\u5f55\u6821\u9a8c\u5931\u8d25', '資料夾檢查失敗'],
  ['\u6307\u5411\u540c\u4e00\u6570\u636e\u5e93\u6587\u4ef6', '使用同一個資料庫檔案'], ['\u6570\u636e\u5e93\u6587\u4ef6\u7f3a\u5931', '資料庫檔案遺失'], ['\u5df2\u542f\u7528', '已啟用的'], ['\u4e0e', '與'], ['\u8d26\u5957', '公司'],
];
const reasonTw = v => REASON_TW.reduce((t, [a, b]) => t.split(a).join(b), String(v || ''));
const RECOVERY_MIN_PWD_FLOOR = 12;
const FORBIDDEN_ARGV_FLAGS = ['--password', '-p', '--new-password'];
const RECOVERY_STATE_FILENAME = '.admin-recovery-state.json';
const MIGRATION_STATE_FILENAME = '.deployment-migration-state.json';
const RECOVERY_TMP_PREFIX = '.recovery-tmp-';

function getRecoveryStatePath(dataDir) {
  return path.join(path.resolve(dataDir), RECOVERY_STATE_FILENAME);
}

function getRealRoot(dir) {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isPathWithinRoot(candidatePath, realRoot) {
  return ledgerPaths.isInsideDir(candidatePath, realRoot);
}

function resolveDeepestExistingRealPath(targetPath) {
  return ledgerPaths.realpathWithMissingLeaf(targetPath);
}

// W2 + W3: 与 src/portal.js 共享同一套规范化账套路径校验规则
function validatePathWithinRoot(candidatePath, realRoot, lexicalRoot = '') {
  return ledgerPaths.validatePathWithinRoot(candidatePath, realRoot, lexicalRoot);
}

function fsyncFile(filePath) {
  let fd;
  try {
    // 本 fork：Windows 的 FlushFileBuffers 需要寫入權限，用唯讀開檔再 fsync 會得到 EPERM，
    // 讓重設管理員密碼在備份時就失敗（原作者 v3.2.0 也是這樣）。Windows 改用讀寫開檔，不會截斷內容。
    fd = fs.openSync(filePath, process.platform === 'win32' ? 'r+' : 'r');
    fs.fsyncSync(fd);
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

function fsyncDir(dirPath) {
  let fd;
  try {
    fd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(fd);
  } catch {
    // Some platforms (notably Windows NTFS) do not support fsync on directory fds
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

function computeDbStateDigest(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const parts = [];
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
    parts.push('tables:' + tables.join(','));
    for (const tbl of tables) {
      try {
        const cnt = db.prepare(`SELECT COUNT(*) AS n FROM "${String(tbl).replace(/"/g, '""')}"`).get().n;
        parts.push(`cnt:${tbl}=${cnt}`);
      } catch {}
    }
    if (tables.includes('users')) {
      const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
      const selCols = ['id', 'username', 'salt', 'hash', ...(cols.has('role') ? ['role'] : []), ...(cols.has('disabled') ? ['disabled'] : []), ...(cols.has('admin') ? ['admin'] : [])];
      const rows = db.prepare(`SELECT ${selCols.join(', ')} FROM users ORDER BY username, id`).all();
      parts.push('users:' + JSON.stringify(rows));
    }
    if (tables.includes('sessions')) {
      const sRows = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
      parts.push('sessions:' + sRows);
    }
    return crypto.createHash('sha256').update(parts.join('\n')).digest('hex');
  } finally {
    db.close();
  }
}

function writeAtomicJsonFile(filePath, obj, mode = 0o600, opts = {}) {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const data = JSON.stringify(obj, null, 2) + '\n';
  const fd = fs.openSync(tmpPath, 'w', mode);
  try {
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
  try { fs.chmodSync(filePath, mode); } catch {}
  fsyncDir(path.dirname(filePath));
  if (opts.verifyAcl) {
    restrictPathToAdminOnly(filePath, { isDir: false, aclHook: opts.aclHook, aclVerifyHook: opts.aclVerifyHook });
  }
}

function readRecoveryState(dataDir) {
  const statePath = getRecoveryStatePath(dataDir);
  if (!fs.existsSync(statePath)) return null;
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    return { path: statePath, valid: true, state: parsed };
  } catch (e) {
    return { path: statePath, valid: false, error: `作業紀錄檔無法解析: ${e.message}`, state: null };
  }
}

// W6: 尽力清零并递归删除敏感临时文件/目录，且强制校验确实已不存在
function secureDeleteAndVerify(filePath, opts = {}) {
  if (!filePath || !fs.existsSync(filePath)) return true;
  if (typeof opts.unlinkHook === 'function') {
    opts.unlinkHook(filePath);
    if (fs.existsSync(filePath)) {
      throw new RecoveryError('CLEANUP_FAILED', `暫存密碼檔案無法確認刪除: ${path.basename(filePath)}`);
    }
    return true;
  }
  const zeroFile = fp => {
    try {
      const st = fs.lstatSync(fp);
      if (st.isFile() && st.size > 0 && st.size <= 1024 * 1024) {
        const fd = fs.openSync(fp, 'r+');
        try {
          fs.writeSync(fd, Buffer.alloc(st.size, 0), 0, st.size, 0);
          try { fs.fsyncSync(fd); } catch {}
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch {}
    try {
      fs.unlinkSync(fp);
    } catch (e) {
      throw new RecoveryError('CLEANUP_FAILED', `暫存密碼檔案刪除失敗（${path.basename(fp)}）: ${e.message}`);
    }
    if (fs.existsSync(fp)) {
      throw new RecoveryError('CLEANUP_FAILED', `暫存密碼檔案刪除後仍存在（${path.basename(fp)}）`);
    }
  };
  const stTop = fs.lstatSync(filePath);
  if (stTop.isDirectory()) {
    for (const ent of fs.readdirSync(filePath, { withFileTypes: true })) {
      const child = path.join(filePath, ent.name);
      if (ent.isDirectory()) secureDeleteAndVerify(child, opts);
      else zeroFile(child);
    }
    try {
      fs.rmSync(filePath, { recursive: true, force: true });
    } catch (e) {
      throw new RecoveryError('CLEANUP_FAILED', `暫存密碼資料夾刪除失敗（${path.basename(filePath)}）: ${e.message}`);
    }
    if (fs.existsSync(filePath)) {
      throw new RecoveryError('CLEANUP_FAILED', `暫存密碼資料夾刪除後仍存在（${path.basename(filePath)}）`);
    }
    return true;
  }
  zeroFile(filePath);
  return true;
}

// P2-W7: 校验最终生效的访问控制策略（Windows 验证 Get-Acl 保护继承关闭、所有者、拒绝 Deny/继承 ACE、目录 OI+CI 继承并递归校验全部后代；POSIX 递归校验非符号链接、属主及 0700/0600）
function verifyPathAdminOnlyAcl(targetPath, { isDir = false, aclVerifyHook = null } = {}) {
  if (typeof aclVerifyHook === 'function') {
    const res = aclVerifyHook(targetPath, { isDir });
    if (res === false) {
      throw new RecoveryError('ACL_VERIFY_FAILED', `最終有效存取權限檢查未通過: ${path.basename(targetPath)}`);
    }
    return true;
  }
  if (process.platform === 'win32') {
    const escaped = String(targetPath).replace(/'/g, "''");
    const psCmd = [
      `$allowed = @('S-1-5-32-544','S-1-5-18');`,
      `function Check-One($p, $expectDir, $isRoot) {`,
      `  $item = Get-Item -LiteralPath $p -Force -ErrorAction Stop;`,
      `  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 9 };`,
      `  $acl = Get-Acl -LiteralPath $p -ErrorAction Stop;`,
      `  if ($isRoot -and (-not $acl.AreAccessRulesProtected)) { exit 2 };`,
      `  $ownerSid = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;`,
      `  if ($allowed -notcontains $ownerSid) { exit 6 };`,
      `  $seen = @{};`,
      `  foreach ($r in $acl.Access) {`,
      `    if ($isRoot -and $r.IsInherited) { exit 7 };`,
      `    if ($r.AccessControlType -eq 'Deny') { exit 8 };`,
      `    try { $sid = $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { exit 3 };`,
      `    if ($allowed -notcontains $sid) { exit 4 };`,
      `    $isFull = ($r.AccessControlType -eq 'Allow' -and (($r.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl));`,
      `    if ($expectDir) {`,
      `      $inhOk = (($r.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ContainerInherit) -ne 0) -and (($r.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -ne 0) -and ($r.PropagationFlags -eq [Security.AccessControl.PropagationFlags]::None);`,
      `      if ($isFull -and $inhOk) { $seen[$sid] = $true }`,
      `    } else {`,
      `      if ($isFull) { $seen[$sid] = $true }`,
      `    }`,
      `  };`,
      `  if (-not ($seen.ContainsKey('S-1-5-32-544') -and $seen.ContainsKey('S-1-5-18'))) { exit 5 };`,
      `};`,
      `Check-One '${escaped}' ${isDir ? '$true' : '$false'} $true;`,
      ...(isDir ? [
        `Get-ChildItem -LiteralPath '${escaped}' -Recurse -Force -ErrorAction Stop | ForEach-Object { Check-One $_.FullName $_.PSIsContainer $false };`,
      ] : []),
      `exit 0`,
    ].join(' ');
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      throw new RecoveryError('ACL_VERIFY_FAILED', `NTFS 有效 ACL/擁有者/後代繼承檢查失敗（${path.basename(targetPath)}）: ${e.message}`);
    }
    return true;
  }
  const checkPosixOne = (fp) => {
    const lst = fs.lstatSync(fp);
    if (lst.isSymbolicLink()) throw new Error(`目標路徑不能為符號連結 (${path.basename(fp)})`);
    if (typeof process.getuid === 'function' && lst.uid !== process.getuid()) {
      throw new Error(`擁有者不相符 (${path.basename(fp)}: ${lst.uid} !== ${process.getuid()})`);
    }
    const actual = lst.mode & 0o777;
    if ((actual & 0o077) !== 0) {
      throw new Error(`其他使用者仍有存取權限 (${path.basename(fp)}: ${actual.toString(8)})`);
    }
    if (lst.isDirectory()) {
      for (const ent of fs.readdirSync(fp, { withFileTypes: true })) {
        checkPosixOne(path.join(fp, ent.name));
      }
    }
  };
  try {
    checkPosixOne(targetPath);
  } catch (e) {
    throw new RecoveryError('ACL_VERIFY_FAILED', `有效存取權限檢查失敗（${path.basename(targetPath)}）: ${e.message}`);
  }
  return true;
}

// W7 + P2-W7: 在写入任何备份数据或凭据之前先收紧目录/文件权限并验证最终生效 ACL；失败即中止并清理
function restrictPathToAdminOnly(targetPath, { isDir = false, aclHook = null, aclVerifyHook = null } = {}) {
  if (typeof aclHook === 'function') {
    const res = aclHook(targetPath, { isDir });
    if (res === false) {
      throw new RecoveryError('ACL_PROTECT_FAILED', `無法限制敏感路徑存取權限: ${path.basename(targetPath)}`);
    }
    return verifyPathAdminOnlyAcl(targetPath, { isDir, aclVerifyHook });
  }
  if (process.platform === 'win32') {
    const grant = isDir
      ? ['*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F']
      : ['*S-1-5-32-544:F', '*S-1-5-18:F'];
    try {
      const ownerArgs = isDir
        ? [targetPath, '/setowner', '*S-1-5-32-544', '/T', '/L']
        : [targetPath, '/setowner', '*S-1-5-32-544', '/L'];
      execFileSync('icacls.exe', ownerArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync('icacls.exe', [targetPath, '/inheritance:r', '/grant:r', ...grant], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      throw new RecoveryError('ACL_PROTECT_FAILED', `icacls 限制權限失敗（${path.basename(targetPath)}）: ${e.message}`);
    }
    return verifyPathAdminOnlyAcl(targetPath, { isDir, aclVerifyHook });
  }
  try {
    const wantMode = isDir ? 0o700 : 0o600;
    fs.chmodSync(targetPath, wantMode);
  } catch (e) {
    throw new RecoveryError('ACL_PROTECT_FAILED', `限制權限失敗（${path.basename(targetPath)}）: ${e.message}`);
  }
  return verifyPathAdminOnlyAcl(targetPath, { isDir, aclVerifyHook });
}

function getRecoveryMinPwdLen(env = process.env) {
  return Math.max(RECOVERY_MIN_PWD_FLOOR, parseMinPwdLen(env));
}

function hashPwd(pwd, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(pwd), salt, 64).toString('hex') };
}

function checkPwd(userRow, pwd) {
  if (!userRow || !userRow.salt || !userRow.hash) return false;
  const a = Buffer.from(hashPwd(pwd, userRow.salt).hash, 'hex');
  const b = Buffer.from(String(userRow.hash), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

class RecoveryError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'RecoveryError';
    this.code = code;
    this.rolledBack = !!extra.rolledBack;
    this.dbRolledBack = extra.dbRolledBack !== undefined ? !!extra.dbRolledBack : this.rolledBack;
    this.cleanupOk = extra.cleanupOk;
    this.startupBlocked = extra.startupBlocked;
    this.backupDir = extra.backupDir || '';
    this.exitCode = extra.exitCode || 1;
  }
}

function safeTimestamp() {
  const d = new Date();
  const pad = (n, l = 2) => String(n).padStart(l, '0');
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    '-' +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds()) +
    '-' +
    pad(d.getMilliseconds(), 3)
  );
}

function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(filePath));
  return h.digest('hex');
}

function sqlQuote(str) {
  return "'" + String(str).replace(/'/g, "''") + "'";
}

function tableExists(db, name) {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  return !!(row && row.ok);
}

function checkIntegrity(db, quick = false) {
  const pragma = quick ? 'PRAGMA integrity_check(1)' : 'PRAGMA integrity_check';
  const rows = db.prepare(pragma).all();
  if (!rows.length) return { ok: false, message: '沒有檢查結果' };
  const msgs = rows.map(r => String(Object.values(r)[0] || ''));
  const ok = msgs.length === 1 && msgs[0].toLowerCase() === 'ok';
  return { ok, message: ok ? 'ok' : msgs.slice(0, 3).join('; ') };
}

function discoverLedgerFiles(dataDir) {
  const resolved = path.resolve(dataDir);
  const realDataDir = getRealRoot(resolved);
  const registryPath = path.join(resolved, 'registry.db');
  const rootDbPath = path.join(resolved, 'erp.db');
  const companiesDir = path.join(resolved, 'companies');
  const diskCompanies = [];
  if (fs.existsSync(companiesDir)) {
    try {
      for (const ent of fs.readdirSync(companiesDir, { withFileTypes: true })) {
        if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
        const p = path.join(companiesDir, ent.name, 'erp.db');
        if (!fs.existsSync(p)) continue;
        const v = validatePathWithinRoot(p, realDataDir, resolved);
        diskCompanies.push({
          code: ent.name,
          dbPath: v.ok ? v.realResolved : path.resolve(p),
          pathViolation: !v.ok,
          pathError: v.ok ? '' : reasonTw(v.reason),
        });
      }
    } catch {
      // handled later during permission checks
    }
  }
  return {
    dataDir: resolved,
    realDataDir,
    registryPath,
    hasRegistry: fs.existsSync(registryPath),
    rootDbPath,
    hasRootDb: fs.existsSync(rootDbPath),
    diskCompanies,
  };
}

function readLedgerSnapshot(ledger) {
  if (ledger.pathViolation) {
    return {
      code: ledger.code,
      name: ledger.name || ledger.code,
      dir: ledger.dir,
      dbPath: ledger.dbPath,
      enabled: !!ledger.enabled,
      legacy: !!ledger.legacy,
      orphan: !!ledger.orphan,
      exists: false,
      missing: false,
      pathViolation: true,
      integrityOk: false,
      error: ledger.pathError || '公司路徑不在 x.erp 的資料夾內',
      users: [],
      sessionsByUserId: {},
    };
  }
  const info = {
    code: ledger.code,
    name: ledger.name || ledger.code,
    dir: ledger.dir,
    dbPath: ledger.dbPath,
    enabled: !!ledger.enabled,
    legacy: !!ledger.legacy,
    orphan: !!ledger.orphan,
    exists: fs.existsSync(ledger.dbPath),
    missing: false,
    pathViolation: false,
    integrityOk: true,
    error: '',
    users: [],
    sessionsByUserId: {},
  };
  if (!info.exists) return info;

  let db;
  try {
    db = new DatabaseSync(info.dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000;');
    const ic = checkIntegrity(db, false);
    info.integrityOk = ic.ok;
    if (!ic.ok) info.error = `資料庫完整性檢查失敗: ${ic.message}`;

    if (tableExists(db, 'meta')) {
      const sRow = db.prepare("SELECT value FROM meta WHERE key = 'settings'").get();
      if (sRow && sRow.value) {
        try {
          const parsed = JSON.parse(sRow.value);
          const cname = String(parsed.company || '').trim();
          if (cname && (!ledger.name || ledger.name === ledger.code)) info.name = cname;
        } catch {}
      }
    }
    if (tableExists(db, 'users')) {
      info.users = db
        .prepare('SELECT id, username, name, role, disabled FROM users ORDER BY rowid')
        .all()
        .map(u => ({
          id: String(u.id),
          username: String(u.username),
          name: String(u.name || u.username),
          role: String(u.role || 'user'),
          disabled: Number(u.disabled) !== 0 ? 1 : 0,
        }));
    }
    if (tableExists(db, 'sessions')) {
      const rows = db.prepare('SELECT user_id, COUNT(*) AS n FROM sessions GROUP BY user_id').all();
      for (const r of rows) info.sessionsByUserId[String(r.user_id)] = Number(r.n) || 0;
    }
  } catch (e) {
    info.integrityOk = false;
    info.error = `讀取公司資料庫失敗: ${e.message}`;
  } finally {
    try { if (db) db.close(); } catch {}
  }
  return info;
}

function scanRecoveryTmpPaths(dataDir) {
  let entries;
  try {
    entries = fs.readdirSync(dataDir, { withFileTypes: true });
  } catch (e) {
    throw new RecoveryError('CLEANUP_SCAN_FAILED', `無法掃描資料夾遺留暫存密碼（.recovery-tmp-*）: ${e.message}`);
  }
  return entries
    .filter(ent => ent.name.startsWith(RECOVERY_TMP_PREFIX))
    .map(ent => path.join(dataDir, ent.name));
}

function inspectDataDir(dataDir, opts = {}) {
  const minPwdLen = getRecoveryMinPwdLen(opts.env || process.env);
  const disc = discoverLedgerFiles(dataDir);
  const pendingStateInfo = readRecoveryState(disc.dataDir);
  const migrationStateExists = fs.existsSync(path.join(disc.dataDir, MIGRATION_STATE_FILENAME));
  let leftoverTmpDirs = [];
  let tmpScanError = '';
  try {
    leftoverTmpDirs = scanRecoveryTmpPaths(disc.dataDir).map(p => path.basename(p));
  } catch (e) {
    tmpScanError = e.message;
  }
  const hasBlockers = !!pendingStateInfo || migrationStateExists || leftoverTmpDirs.length > 0 || !!tmpScanError;
  if (!disc.hasRegistry && !disc.hasRootDb && disc.diskCompanies.length === 0) {
    const errors = [];
    if (pendingStateInfo) {
      errors.push(pendingStateInfo.valid
        ? `偵測到未完成的管理員密碼重設作業（${RECOVERY_STATE_FILENAME}: ${pendingStateInfo.state?.status || 'unknown'}），已禁止繼續啟動或重設`
        : pendingStateInfo.error);
    }
    if (migrationStateExists) {
      errors.push(`偵測到未完成的系統搬移作業（${MIGRATION_STATE_FILENAME}），已禁止繼續啟動或重設`);
    }
    if (leftoverTmpDirs.length) {
      errors.push(`偵測到未清理的暫存密碼資料夾（${leftoverTmpDirs.join(', ')}），已禁止繼續啟動或重設`);
    }
    if (tmpScanError) errors.push(tmpScanError);
    return {
      ok: !hasBlockers,
      hasExistingData: false,
      mode: 'fresh',
      dataDir: disc.dataDir,
      minPwdLen,
      defaultUsername: '',
      activeAdmins: [],
      disabledAdmins: [],
      ledgers: [],
      pendingRecovery: pendingStateInfo ? { exists: true, valid: pendingStateInfo.valid, status: pendingStateInfo.state?.status || 'corrupt', backupDir: pendingStateInfo.state?.backupDir || '' } : null,
      migrationStateExists,
      leftoverTmpDirs,
      integrityOk: !hasBlockers,
      errors,
    };
  }

  const errors = [];
  if (pendingStateInfo) {
    errors.push(pendingStateInfo.valid
      ? `偵測到未完成的管理員密碼重設作業（${RECOVERY_STATE_FILENAME}: ${pendingStateInfo.state?.status || 'unknown'}），請先執行 rollback 還原備份後再操作`
      : pendingStateInfo.error);
  }
  if (migrationStateExists) {
    errors.push(`偵測到未完成的系統搬移作業（${MIGRATION_STATE_FILENAME}），已禁止啟動或繼續重設`);
  }
  if (leftoverTmpDirs.length) {
    errors.push(`偵測到未清理的暫存密碼資料夾（${leftoverTmpDirs.join(', ')}），已禁止啟動或繼續重設`);
  }
  if (tmpScanError) errors.push(tmpScanError);
  let registryInfo = null;
  const rawLedgers = [];
  const seenDbPaths = new Set();

  if (disc.hasRegistry) {
    let reg;
    try {
      reg = new DatabaseSync(disc.registryPath, { readOnly: true });
      reg.exec('PRAGMA busy_timeout = 3000;');
      const ic = checkIntegrity(reg, false);
      if (!ic.ok) errors.push(`registry.db 完整性檢查失敗: ${ic.message}`);
      const companies = tableExists(reg, 'companies')
        ? reg.prepare('SELECT id, code, name, dir, enabled FROM companies ORDER BY created, rowid').all()
        : [];
      const regUsers = tableExists(reg, 'users')
        ? reg.prepare('SELECT id, username, name, admin FROM users ORDER BY created, rowid').all()
        : [];
      const regSessionsByUser = {};
      if (tableExists(reg, 'sessions')) {
        for (const r of reg.prepare('SELECT user_id, COUNT(*) AS n FROM sessions GROUP BY user_id').all()) {
          regSessionsByUser[String(r.user_id)] = Number(r.n) || 0;
        }
      }
      registryInfo = {
        dbPath: disc.registryPath,
        integrityOk: ic.ok,
        error: ic.ok ? '' : `registry.db 完整性檢查失敗: ${ic.message}`,
        users: regUsers.map(u => ({
          id: String(u.id),
          username: String(u.username),
          name: String(u.name || u.username),
          admin: Number(u.admin) !== 0 ? 1 : 0,
        })),
        sessionsByUserId: regSessionsByUser,
      };
      // P1-W2: 与 src/portal.js 共享 validatePortalLedgers，严格拒绝空 dir、路径越界、重复登记和启用账套缺库
      const sharedCheck = ledgerPaths.validatePortalLedgers(companies, disc.realDataDir, {
        requireExistingForEnabled: true,
        extraLexicalRoot: disc.dataDir,
      });
      const violationByCode = new Map();
      for (const v of sharedCheck.violations) {
        if (!violationByCode.has(v.code)) violationByCode.set(v.code, v);
      }
      for (const c of companies) {
        const code = String(c.code || '');
        const rawDir = String(c.dir || '');
        const enabled = Number(c.enabled) !== 0;
        const resolvedEntry = sharedCheck.entries.find(e => e.code === code) || null;
        const violation = violationByCode.get(code) || null;
        if (violation && violation.codeError !== 'LEDGER_DB_MISSING') {
          rawLedgers.push({
            code,
            name: String(c.name || code),
            dir: rawDir,
            dbPath: violation.dbPath || (rawDir ? path.resolve(rawDir, 'erp.db') : ''),
            enabled,
            legacy: false,
            orphan: false,
            pathViolation: true,
            pathError: reasonTw(violation.reason),
          });
          continue;
        }
        const dbPath = resolvedEntry?.dbPath || (rawDir ? path.resolve(rawDir, 'erp.db') : '');
        seenDbPaths.add(dbPath);
        rawLedgers.push({
          code,
          name: String(c.name || code),
          dir: dbPath ? path.dirname(dbPath) : rawDir,
          dbPath,
          enabled,
          legacy: false,
          orphan: false,
          pathViolation: false,
          pathError: '',
        });
      }
    } catch (e) {
      const msg = `讀取 registry.db 失敗: ${e.message}`;
      errors.push(msg);
      registryInfo = {
        dbPath: disc.registryPath,
        integrityOk: false,
        error: msg,
        users: [],
        sessionsByUserId: {},
      };
    } finally {
      try { if (reg) reg.close(); } catch {}
    }
  } else if (disc.hasRootDb) {
    seenDbPaths.add(path.resolve(disc.rootDbPath));
    rawLedgers.push({
      code: 'default',
      name: '預設公司',
      dir: disc.dataDir,
      dbPath: path.resolve(disc.rootDbPath),
      enabled: true,
      legacy: true,
      orphan: false,
    });
  }

  for (const dc of disc.diskCompanies) {
    const rp = path.resolve(dc.dbPath);
    if (seenDbPaths.has(rp)) continue;
    seenDbPaths.add(rp);
    rawLedgers.push({
      code: dc.code,
      name: dc.code,
      dir: path.dirname(rp),
      dbPath: rp,
      enabled: false,
      legacy: false,
      orphan: true,
      pathViolation: !!dc.pathViolation,
      pathError: dc.pathError ? `公司資料夾 [${dc.code}] 路徑檢查失敗: ${dc.pathError}` : '',
    });
  }

  const ledgers = rawLedgers.map(readLedgerSnapshot);
  for (const l of ledgers) {
    if (l.pathViolation) {
      errors.push(l.error || `[${l.code}] 公司路徑不在 x.erp 的資料夾內`);
      continue;
    }
    // W2: 已启用的公司数据库缺失时，预检绝不得报告完整
    if (l.enabled && !l.orphan && !l.exists) {
      l.missing = true;
      l.integrityOk = false;
      l.error = `已啟用的公司 [${l.code}] 資料庫檔案遺失`;
      errors.push(l.error);
      continue;
    }
    if (l.exists && !l.integrityOk && l.error) errors.push(`[${l.code}] ${l.error}`);
  }

  const mode = disc.hasRegistry ? 'portal' : 'legacy';
  const activeAdmins = [];
  const disabledAdmins = [];
  const disabledSeen = new Set();

  if (mode === 'legacy') {
    const mainLedger = ledgers.find(l => l.legacy) || ledgers[0];
    if (mainLedger) {
      for (const u of mainLedger.users) {
        if (u.role !== 'admin' || u.username === MAINT_USERNAME) continue;
        if (u.disabled) {
          disabledAdmins.push({ username: u.username, name: u.name, ledgers: [mainLedger.code] });
          disabledSeen.add(u.username);
        } else {
          activeAdmins.push({
            username: u.username,
            name: u.name,
            isGlobalAdmin: false,
            affectedLedgers: [mainLedger.code],
            disabledLedgers: [],
            nonAdminLedgers: [],
            sessionCount: mainLedger.sessionsByUserId[u.id] || 0,
          });
        }
      }
    }
  } else if (registryInfo) {
    for (const gu of registryInfo.users) {
      if (!gu.admin || gu.username === MAINT_USERNAME) continue;  // Fork: the hidden maintenance account signs in with a hardware key only
      const activeLedgers = [];
      const disabledLedgers = [];
      const nonAdminLedgers = [];
      let sessionCount = registryInfo.sessionsByUserId[gu.id] || 0;
      for (const l of ledgers) {
        if (!l.exists) continue;
        const row = l.users.find(u => u.username === gu.username);
        if (!row) continue;
        sessionCount += l.sessionsByUserId[row.id] || 0;
        if (row.disabled) disabledLedgers.push(l.code);
        else if (row.role === 'admin') activeLedgers.push(l.code);
        else nonAdminLedgers.push(l.code);
      }
      if (disabledLedgers.length > 0 && activeLedgers.length === 0) {
        disabledAdmins.push({ username: gu.username, name: gu.name, ledgers: disabledLedgers });
        disabledSeen.add(gu.username);
      } else {
        activeAdmins.push({
          username: gu.username,
          name: gu.name,
          isGlobalAdmin: true,
          affectedLedgers: ['registry', ...activeLedgers],
          disabledLedgers,
          nonAdminLedgers,
          sessionCount,
        });
      }
    }
    // 补充账套内单独存在的禁用管理员（方便明确展示，绝不隐式启用）
    for (const l of ledgers) {
      if (!l.exists) continue;
      for (const u of l.users) {
        if (u.role === 'admin' && u.disabled && u.username !== MAINT_USERNAME && !disabledSeen.has(u.username)) {
          disabledSeen.add(u.username);
          const allDis = ledgers
            .filter(x => x.exists && x.users.some(y => y.username === u.username && y.disabled))
            .map(x => x.code);
          disabledAdmins.push({ username: u.username, name: u.name, ledgers: allDis });
        }
      }
    }
  }

  const defaultUsername = activeAdmins.some(a => a.username === 'admin')
    ? 'admin'
    : (activeAdmins[0]?.username || '');

  const integrityOk = errors.length === 0
    && !pendingStateInfo
    && (registryInfo ? registryInfo.integrityOk : true)
    && ledgers.every(l => !l.pathViolation && !(l.enabled && !l.orphan && !l.exists) && (!l.exists || l.integrityOk));

  return {
    ok: integrityOk && activeAdmins.length > 0,
    hasExistingData: true,
    mode,
    dataDir: disc.dataDir,
    minPwdLen,
    defaultUsername,
    activeAdmins,
    disabledAdmins,
    pendingRecovery: pendingStateInfo ? { exists: true, valid: pendingStateInfo.valid, status: pendingStateInfo.state?.status || 'corrupt', backupDir: pendingStateInfo.state?.backupDir || '' } : null,
    migrationStateExists,
    leftoverTmpDirs,
    tmpScanError,
    ledgers: ledgers.map(l => ({
      code: l.code,
      name: l.name,
      dbPath: l.dbPath,
      enabled: l.enabled,
      legacy: l.legacy,
      orphan: l.orphan,
      exists: l.exists,
      missing: !!l.missing,
      pathViolation: !!l.pathViolation,
      integrityOk: l.integrityOk,
      error: l.error,
    })),
    integrityOk,
    errors,
    _internal: {
      realDataDir: disc.realDataDir,
      registryPath: disc.hasRegistry ? disc.registryPath : '',
      registryInfo,
      fullLedgers: ledgers,
    },
  };
}

function publicInspectResult(result) {
  const { _internal, ...pub } = result;
  pub.ledgers = (pub.ledgers || []).map(({ dbPath, ...rest }) => rest);
  return pub;
}

function checkLocalAdminPrivilege(opts = {}) {
  if (typeof opts.isPrivileged === 'boolean') return opts.isPrivileged;
  if (process.env.XERP_RECOVERY_SIMULATE_NON_ADMIN === '1') return false;
  if (process.platform === 'win32') {
    // Fork: ask Windows for the token's effective role. The text of `whoami /groups` is translated, so a
    // non-elevated administrator ("deny only" group) could not be told apart on a Chinese Windows.
    try {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return out === 'True';
    } catch {}
    try {
      execFileSync('net', ['session'], { stdio: ['ignore', 'ignore', 'ignore'] });
      return true;
    } catch {
      return false;
    }
  }
  if (opts.requirePrivilegeCheck) return false;
  return true;
}

function isServiceRunning(opts = {}) {
  if (typeof opts.serviceRunning === 'boolean') return opts.serviceRunning;
  if (process.platform === 'win32' && opts.appDir) {
    const cleanDir = path.resolve(opts.appDir).replace(/'/g, "''");
    const cmd = `Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${cleanDir}', [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1 -ExpandProperty ProcessId`;
    try {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return !!out;
    } catch {
      return false;
    }
  }
  return false;
}

function verifyServiceAndPermissions(inspection, opts = {}) {
  if (isServiceRunning(opts)) {
    throw new RecoveryError('SERVICE_RUNNING', '偵測到 x.erp 服務仍在執行，請先停止服務後再執行管理員密碼重設');
  }
  const dataDir = inspection.dataDir;
  const checkRW = (target, label) => {
    try {
      fs.accessSync(target, fs.constants.R_OK | fs.constants.W_OK);
    } catch (e) {
      throw new RecoveryError('PERMISSION_DENIED', `缺少讀寫權限（${label}）: ${e.message}`);
    }
  };
  checkRW(dataDir, '資料夾');
  const backupRoot = path.join(dataDir, 'backups');
  if (fs.existsSync(backupRoot)) checkRW(backupRoot, '備份資料夾');

  const dbTargets = [];
  if (inspection._internal.registryPath) {
    dbTargets.push({ key: 'registry', code: 'registry', livePath: inspection._internal.registryPath });
  }
  const realDataDir = inspection._internal.realDataDir || getRealRoot(dataDir);
  for (const l of inspection._internal.fullLedgers) {
    if (l.pathViolation) {
      throw new RecoveryError('LEDGER_PATH_OUTSIDE_ROOT', l.error || `公司 [${l.code}] 路徑不在 x.erp 的資料夾內`);
    }
    if (l.enabled && !l.orphan && !l.exists) {
      throw new RecoveryError('LEDGER_DB_MISSING', l.error || `已啟用的公司 [${l.code}] 資料庫檔案遺失`);
    }
    if (l.exists) {
      const checkDb = validatePathWithinRoot(l.dbPath, realDataDir, dataDir);
      if (!checkDb.ok) {
        throw new RecoveryError('LEDGER_PATH_OUTSIDE_ROOT', `公司 [${l.code}] 路徑不在 x.erp 的資料夾內: ${reasonTw(checkDb.reason)}`);
      }
      dbTargets.push({ key: `company-${l.code}`, code: l.code, livePath: checkDb.realResolved });
    }
  }

  for (const t of dbTargets) {
    checkRW(path.dirname(t.livePath), `${t.code} 資料夾`);
    checkRW(t.livePath, `${t.code} 資料庫`);
    let db;
    try {
      db = new DatabaseSync(t.livePath);
      db.exec('PRAGMA busy_timeout = 1500;');
      const ic = checkIntegrity(db, false);
      if (!ic.ok) {
        throw new RecoveryError('DB_CORRUPT', `資料庫 [${t.code}] 完整性檢查失敗: ${ic.message}`);
      }
      db.exec('BEGIN IMMEDIATE;');
      db.exec('ROLLBACK;');
    } catch (e) {
      if (e instanceof RecoveryError) throw e;
      if (/locked|busy/i.test(String(e.message || ''))) {
        throw new RecoveryError('DB_LOCKED', `資料庫 [${t.code}] 目前被佔用鎖定，請確認服務已完全停止: ${e.message}`);
      }
      throw new RecoveryError('DB_CHECK_FAILED', `資料庫 [${t.code}] 預檢失敗: ${e.message}`);
    } finally {
      try { if (db) db.close(); } catch {}
    }
  }
  return dbTargets;
}

function createConsistentBackup(dbTargets, dataDir, meta, opts = {}) {
  const backupRoot = path.join(dataDir, 'backups');
  fs.mkdirSync(backupRoot, { recursive: true });
  const backupDir = path.join(backupRoot, `admin-recovery-${safeTimestamp()}-${crypto.randomBytes(2).toString('hex')}`);
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  // W7 + P2-W7: 在写入任何备份数据库或清单文件前先收紧并验证最终生效 ACL；失败即销毁目录并中止
  try {
    restrictPathToAdminOnly(backupDir, { isDir: true, aclHook: opts.aclHook, aclVerifyHook: opts.aclVerifyHook });
  } catch (e) {
    try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {}
    throw e;
  }

  const files = [];
  for (const t of dbTargets) {
    const safeFile = t.key.replace(/[^A-Za-z0-9_.-]/g, '_') + '.db';
    const backupPath = path.join(backupDir, safeFile);
    let db;
    try {
      db = new DatabaseSync(t.livePath);
      db.exec('PRAGMA busy_timeout = 3000;');
      const cp = db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
      if (cp && Number(cp.busy) !== 0) {
        throw new RecoveryError('DB_LOCKED', `資料庫 [${t.code}] WAL 檢查點被佔用，請確認服務已完全停止`);
      }
      db.exec(`VACUUM INTO ${sqlQuote(backupPath)};`);
    } finally {
      try { if (db) db.close(); } catch {}
    }
    fsyncFile(backupPath);
    if (process.platform !== 'win32') {
      try { fs.chmodSync(backupPath, 0o600); } catch {}
    }
    let verifyDb;
    try {
      verifyDb = new DatabaseSync(backupPath, { readOnly: true });
      const ic = checkIntegrity(verifyDb, false);
      if (!ic.ok) {
        throw new RecoveryError('BACKUP_VERIFY_FAILED', `備份檔案 [${t.code}] 完整性檢查失敗: ${ic.message}`);
      }
    } finally {
      try { if (verifyDb) verifyDb.close(); } catch {}
    }
    const stat = fs.statSync(backupPath);
    files.push({
      key: t.key,
      code: t.code,
      livePath: t.livePath,
      backupPath,
      sha256: sha256File(backupPath),
      preStateDigest: computeDbStateDigest(backupPath),
      bytes: stat.size,
    });
  }

  const manifest = {
    createdAt: new Date().toISOString(),
    username: meta.username,
    actor: meta.actor,
    mode: meta.mode,
    files,
  };
  const manifestPath = path.join(backupDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
  fsyncFile(manifestPath);
  try {
    restrictPathToAdminOnly(manifestPath, { isDir: false, aclHook: opts.aclHook, aclVerifyHook: opts.aclVerifyHook });
  } catch (e) {
    try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {}
    throw e;
  }
  fsyncDir(backupDir);
  // P2-W7: 全部备份库与 manifest.json 实际写入完成后，再次校验目录与全部已创建后代的最终有效访问控制策略及继承；失败即销毁备份目录并中止
  try {
    verifyPathAdminOnlyAcl(backupDir, { isDir: true, aclVerifyHook: opts.aclVerifyHook });
  } catch (e) {
    try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {}
    throw e;
  }
  const manifestSha256 = sha256File(manifestPath);
  return { backupDir, manifest, manifestPath, manifestSha256 };
}

function rollbackAll(manifest, opts = {}) {
  if (!manifest || !Array.isArray(manifest.files)) return { ok: false, failedTargets: ['manifest'] };
  const failedTargets = [];
  for (const f of manifest.files) {
    try {
      if (!fs.existsSync(f.backupPath)) { failedTargets.push(`${f.code}:backup_missing`); continue; }
      const bHash = sha256File(f.backupPath);
      if (bHash !== f.sha256) { failedTargets.push(`${f.code}:backup_sha_mismatch`); continue; }
      // P1-W4: 必须删除并校验 -wal/-shm/-journal 辅助文件全部不存在
      let auxFailed = false;
      for (const suffix of ['-wal', '-shm', '-journal']) {
        const side = f.livePath + suffix;
        if (!fs.existsSync(side)) continue;
        try { fs.unlinkSync(side); } catch { auxFailed = true; }
        if (fs.existsSync(side)) auxFailed = true;
      }
      if (auxFailed) { failedTargets.push(`${f.code}:aux_cleanup_failed`); continue; }
      const tmpRestore = f.livePath + '.rollback-tmp';
      fs.copyFileSync(f.backupPath, tmpRestore);
      fsyncFile(tmpRestore);
      const rHash = sha256File(tmpRestore);
      if (rHash !== f.sha256) {
        try { fs.unlinkSync(tmpRestore); } catch {}
        failedTargets.push(`${f.code}:tmp_sha_mismatch`);
        continue;
      }
      fs.renameSync(tmpRestore, f.livePath);
      fsyncDir(path.dirname(f.livePath));
      if (sha256File(f.livePath) !== f.sha256) { failedTargets.push(`${f.code}:live_sha_mismatch`); continue; }
      const verifyDb = new DatabaseSync(f.livePath, { readOnly: true });
      try {
        const ic = checkIntegrity(verifyDb, false);
        if (!ic.ok) { failedTargets.push(`${f.code}:integrity_failed`); continue; }
      } finally {
        verifyDb.close();
      }
      if (f.preStateDigest && computeDbStateDigest(f.livePath) !== f.preStateDigest) {
        failedTargets.push(`${f.code}:state_digest_mismatch`);
        continue;
      }
    } catch (e) {
      failedTargets.push(`${f.code}:${e.message || 'error'}`);
    }
  }
  const ok = failedTargets.length === 0;
  return opts.detailed ? { ok, failedTargets } : ok;
}

function clearMustChangePwd(db, userId) {
  if (!tableExists(db, 'meta')) return;
  const row = db.prepare("SELECT value FROM meta WHERE key = 'mustChangePwdUsers'").get();
  if (!row || !row.value) return;
  try {
    const map = JSON.parse(row.value) || {};
    if (map && Object.prototype.hasOwnProperty.call(map, userId)) {
      delete map[userId];
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('mustChangePwdUsers', ?)").run(JSON.stringify(map));
    }
  } catch {}
}

function writeAuditEntry(db, username, action, detail) {
  if (!tableExists(db, 'audit')) return;
  db.prepare('INSERT INTO audit (time, username, action, detail, ip) VALUES (?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), username, action, String(detail).slice(0, 300), 'local-installer');
}

function applyAdminRecovery(options = {}) {
  const dataDir = path.resolve(String(options.dataDir || ''));
  const targetUsername = String(options.username || '').trim();
  const password = options.password === undefined || options.password === null ? '' : String(options.password);
  const actor = String(options.actor || 'local-admin').trim() || 'local-admin';
  const env = options.env || process.env;
  const minPwdLen = getRecoveryMinPwdLen(env);

  if (!dataDir) {
    throw new RecoveryError('INVALID_DATA_DIR', '沒有指定資料夾');
  }
  if (!checkLocalAdminPrivilege(options)) {
    throw new RecoveryError('NOT_LOCAL_ADMIN', '只有這台電腦的 Windows 管理員可以重設密碼', { exitCode: 5 });
  }
  if (options.confirmLocalAdmin !== true) {
    throw new RecoveryError('CONFIRMATION_REQUIRED', '必須先確認本機管理員身分及登入狀態失效提示後才能重設');
  }
  if (!targetUsername) {
    throw new RecoveryError('TARGET_REQUIRED', '未指定要重設的管理員帳號');
  }
  if (password.trim().length === 0 || password.length < minPwdLen) {
    throw new RecoveryError('WEAK_PASSWORD', `新密碼太短或全是空白（目前設定要求至少 ${minPwdLen} 碼）`);
  }

  const inspection = inspectDataDir(dataDir, { env });
  if (inspection.pendingRecovery && inspection.pendingRecovery.exists) {
    throw new RecoveryError('RECOVERY_IN_PROGRESS', `偵測到未完成的管理員密碼重設作業（${inspection.pendingRecovery.status}），請先執行 rollback 還原備份後再試`, { cleanupOk: true, startupBlocked: true });
  }
  if (inspection.migrationStateExists) {
    throw new RecoveryError('MIGRATION_IN_PROGRESS', `偵測到未完成的系統搬移作業（${MIGRATION_STATE_FILENAME}），已禁止執行密碼重設`, { cleanupOk: true, startupBlocked: true });
  }
  if (inspection.tmpScanError) {
    throw new RecoveryError('CLEANUP_SCAN_FAILED', inspection.tmpScanError, { cleanupOk: false, startupBlocked: true });
  }
  if (!inspection.hasExistingData) {
    throw new RecoveryError('NO_EXISTING_DATA', '沒有偵測到現有資料，不需要重設');
  }
  if (inspection.ledgers.some(l => l.pathViolation)) {
    const pv = inspection.ledgers.find(l => l.pathViolation);
    throw new RecoveryError('LEDGER_PATH_OUTSIDE_ROOT', pv.error || `公司 [${pv.code}] 路徑不在 x.erp 的資料夾內`);
  }
  if (inspection.ledgers.some(l => l.enabled && !l.orphan && !l.exists)) {
    const miss = inspection.ledgers.find(l => l.enabled && !l.orphan && !l.exists);
    throw new RecoveryError('LEDGER_DB_MISSING', miss.error || `已啟用的公司 [${miss.code}] 資料庫檔案遺失`);
  }
  // 遗留 .recovery-tmp-* 目录由 inspectDataDir 标记 integrityOk=false 以阻止正常启动；applyAdminRecovery 在第 4 步负责统一清理并在失败时 fail-closed 保留 cleanup_failed 状态
  const nonTmpErrors = inspection.errors.filter(e => !e.includes('未清理的暫存密碼資料夾'));
  if (nonTmpErrors.length > 0) {
    throw new RecoveryError('DB_CORRUPT', `現有資料庫完整性異常：${nonTmpErrors.join('；')}`);
  }

  // 校验目标管理员资格与禁用规则（绝不隐式重新启用禁用账号）
  if (targetUsername === MAINT_USERNAME) throw new RecoveryError('TARGET_NOT_FOUND', '找不到管理員帳號');
  if (inspection.mode === 'legacy') {
    const mainLedger = inspection._internal.fullLedgers.find(l => l.legacy) || inspection._internal.fullLedgers[0];
    const row = mainLedger ? mainLedger.users.find(u => u.username === targetUsername) : null;
    if (!row) throw new RecoveryError('TARGET_NOT_FOUND', `找不到管理員帳號: ${targetUsername}`);
    if (row.role !== 'admin') throw new RecoveryError('TARGET_NOT_ADMIN', `帳號 ${targetUsername} 不是管理員，不允許透過安裝程式重設`);
    if (row.disabled) throw new RecoveryError('TARGET_DISABLED', `管理員帳號 ${targetUsername} 已停用，安裝程式不會重新啟用已停用的帳號`);
  } else {
    const regInfo = inspection._internal.registryInfo;
    const gRow = regInfo ? regInfo.users.find(u => u.username === targetUsername) : null;
    if (!gRow) throw new RecoveryError('TARGET_NOT_FOUND', `在共用帳號清單中找不到帳號: ${targetUsername}`);
    if (!gRow.admin) throw new RecoveryError('TARGET_NOT_ADMIN', `帳號 ${targetUsername} 不是系統管理員，不允許透過安裝程式重設`);
    const isDisabledAll = inspection.disabledAdmins.some(a => a.username === targetUsername)
      && !inspection.activeAdmins.some(a => a.username === targetUsername);
    if (isDisabledAll) {
      throw new RecoveryError('TARGET_DISABLED', `管理員帳號 ${targetUsername} 在所有公司中都已停用，安裝程式不會重新啟用已停用的帳號`);
    }
  }

  // 停服、读写权限、锁与完整完整性预检
  const dbTargets = verifyServiceAndPermissions(inspection, options);

  // 一致性备份（先收紧并校验最终 ACL，再写入备份数据并 fsync）
  const { backupDir, manifest, manifestPath, manifestSha256 } = createConsistentBackup(dbTargets, dataDir, {
    username: targetUsername,
    actor,
    mode: inspection.mode,
  }, { aclHook: options.aclHook, aclVerifyHook: options.aclVerifyHook });

  // W4: 写入任何数据库前，先原子持久化事务状态文件（不含任何密码，含 manifestSha256 校验值）
  const statePath = getRecoveryStatePath(dataDir);
  const recoveryState = {
    version: 2,
    status: 'in_progress',
    phase: 'applying',
    startedAt: new Date().toISOString(),
    username: targetUsername,
    actor,
    mode: inspection.mode,
    backupDir,
    manifestPath,
    manifestSha256,
    affectedTargets: dbTargets.map(t => t.code),
  };
  writeAtomicJsonFile(statePath, recoveryState, 0o600, {
    verifyAcl: true,
    aclHook: options.aclHook,
    aclVerifyHook: options.aclVerifyHook,
  });

  if (options.faultInjectAfterStateWrite) {
    // 模拟进程在中途被强杀：保留 .admin-recovery-state.json，不走正常回滚
    throw new RecoveryError('SIMULATED_CRASH', '模擬重設中途異常終止（保留作業紀錄檔）', { backupDir });
  }

  const { salt, hash } = hashPwd(password);
  const affectedLedgers = [];
  const skippedDisabledLedgers = [];
  const updatedActiveLedgerPaths = [];
  let revokedSessions = 0;

  try {
    // 1. 多账套全局注册库
    if (inspection.mode === 'portal' && inspection._internal.registryPath) {
      const reg = new DatabaseSync(inspection._internal.registryPath);
      try {
        reg.exec('PRAGMA busy_timeout = 3000;');
        reg.exec('BEGIN IMMEDIATE;');
        const uRow = reg.prepare('SELECT id, admin FROM users WHERE username = ?').get(targetUsername);
        if (!uRow || Number(uRow.admin) === 0) {
          throw new RecoveryError('TARGET_NOT_ADMIN', `系統管理員帳號狀態異常: ${targetUsername}`);
        }
        reg.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').run(salt, hash, uRow.id);
        if (tableExists(reg, 'sessions')) {
          const info = reg.prepare('DELETE FROM sessions WHERE user_id = ?').run(uRow.id);
          revokedSessions += Number(info.changes) || 0;
        }
        reg.exec('CREATE TABLE IF NOT EXISTS portal_meta (key TEXT PRIMARY KEY, value TEXT);');
        reg.prepare("INSERT OR REPLACE INTO portal_meta (key, value) VALUES ('lastAdminRecovery', ?)").run(
          JSON.stringify({
            time: new Date().toISOString(),
            username: targetUsername,
            actor,
            backupDir,
          })
        );
        reg.exec('COMMIT;');
        affectedLedgers.push('registry');
      } catch (e) {
        try { reg.exec('ROLLBACK;'); } catch {}
        throw e;
      } finally {
        reg.close();
      }
    }

    // 2. 各账套数据库
    for (const ledger of inspection._internal.fullLedgers) {
      if (!ledger.exists) continue;
      if (options.faultInjectOnLedgerCode && options.faultInjectOnLedgerCode === ledger.code) {
        throw new Error(`SIMULATED_LEDGER_FAILURE:${ledger.code}`);
      }
      const db = new DatabaseSync(ledger.dbPath);
      let wrote = false;
      try {
        db.exec('PRAGMA busy_timeout = 3000;');
        db.exec('BEGIN IMMEDIATE;');
        if (!tableExists(db, 'users')) {
          db.exec('ROLLBACK;');
          continue;
        }
        const row = db.prepare('SELECT id, role, disabled FROM users WHERE username = ?').get(targetUsername);
        if (!row) {
          db.exec('ROLLBACK;');
          continue;
        }
        if (Number(row.disabled) !== 0) {
          // 禁用账号：绝不重新启用、绝不修改 salt/hash，仅清理残留会话
          let cleaned = 0;
          if (tableExists(db, 'sessions')) {
            const r = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
            cleaned = Number(r.changes) || 0;
            revokedSessions += cleaned;
          }
          if (cleaned > 0) {
            writeAuditEntry(db, targetUsername, '安裝程式重設管理員密碼跳過停用帳號', `本機管理員(${actor})重設時保持停用狀態不變，已清理殘留的登入狀態`);
            db.exec('COMMIT;');
            wrote = true;
          } else {
            db.exec('ROLLBACK;');
          }
          skippedDisabledLedgers.push(ledger.code);
          continue;
        }
        if (String(row.role) === 'admin') {
          db.prepare("UPDATE users SET salt = ?, hash = ? WHERE id = ? AND role = 'admin' AND disabled = 0")
            .run(salt, hash, row.id);
          if (tableExists(db, 'sessions')) {
            const r = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
            revokedSessions += Number(r.changes) || 0;
          }
          clearMustChangePwd(db, row.id);
          writeAuditEntry(db, targetUsername, '安裝程式重設管理員密碼', `本機管理員(${actor})透過安裝程式保留資料重設密碼，已撤銷舊的登入狀態`);
          db.exec('COMMIT;');
          wrote = true;
          affectedLedgers.push(ledger.code);
          updatedActiveLedgerPaths.push(ledger);
        } else {
          // 非管理员行：不提权、不改密码，仅吊销残留会话
          if (tableExists(db, 'sessions')) {
            const r = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
            const cleaned = Number(r.changes) || 0;
            revokedSessions += cleaned;
            if (cleaned > 0) {
              db.exec('COMMIT;');
              wrote = true;
            } else {
              db.exec('ROLLBACK;');
            }
          } else {
            db.exec('ROLLBACK;');
          }
        }
      } catch (e) {
        if (!wrote) {
          try { db.exec('ROLLBACK;'); } catch {}
        }
        throw e;
      } finally {
        db.close();
      }
    }

    if (options.faultInjectBeforeVerify) {
      throw new Error('SIMULATED_VERIFY_FAILURE');
    }

    // 3. 写入后校验（仍在 try 内，任一校验失败触发全量回滚）
    if (inspection.mode === 'portal' && inspection._internal.registryPath) {
      const reg = new DatabaseSync(inspection._internal.registryPath, { readOnly: true });
      try {
        const ic = checkIntegrity(reg, false);
        if (!ic.ok) throw new Error(`registry.db 寫入後檢查失敗: ${ic.message}`);
        const uRow = reg.prepare('SELECT id, salt, hash FROM users WHERE username = ?').get(targetUsername);
        if (!checkPwd(uRow, password)) throw new Error('registry.db 新密碼檢查失敗');
        if (tableExists(reg, 'sessions')) {
          const left = reg.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(uRow.id).n;
          if (left !== 0) throw new Error('registry.db 舊的登入狀態未完全失效');
        }
      } finally {
        reg.close();
      }
    }

    for (const ledger of updatedActiveLedgerPaths) {
      const db = new DatabaseSync(ledger.dbPath, { readOnly: true });
      try {
        const ic = checkIntegrity(db, false);
        if (!ic.ok) throw new Error(`公司 [${ledger.code}] 寫入後檢查失敗: ${ic.message}`);
        const row = db.prepare('SELECT id, salt, hash, disabled FROM users WHERE username = ?').get(targetUsername);
        if (!row || Number(row.disabled) !== 0 || !checkPwd(row, password)) {
          throw new Error(`公司 [${ledger.code}] 新密碼檢查失敗`);
        }
        if (tableExists(db, 'sessions')) {
          const left = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(row.id).n;
          if (left !== 0) throw new Error(`公司 [${ledger.code}] 舊的登入狀態未完全失效`);
        }
      } finally {
        db.close();
      }
    }

    for (const code of skippedDisabledLedgers) {
      const ledger = inspection._internal.fullLedgers.find(l => l.code === code);
      if (!ledger || !ledger.exists) continue;
      const db = new DatabaseSync(ledger.dbPath, { readOnly: true });
      try {
        const row = db.prepare('SELECT id, disabled FROM users WHERE username = ?').get(targetUsername);
        if (!row || Number(row.disabled) === 0) throw new Error(`公司 [${code}] 停用帳號狀態異常變化`);
        if (tableExists(db, 'sessions')) {
          const left = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(row.id).n;
          if (left !== 0) throw new Error(`公司 [${code}] 停用帳號殘留的登入狀態未清理`);
        }
      } finally {
        db.close();
      }
    }

    // 4. 全部校验通过后，清理遗留的一次性初始密码文件及 .recovery-tmp-* 临时凭据目录（W6：删除失败必抛错并触发回滚，绝不谎报成功）
    const stalePaths = [
      path.join(dataDir, 'admin-password.txt'),
      path.join(dataDir, 'admin-password'),
      path.join(dataDir, 'initial-admin-password.txt'),
      ...updatedActiveLedgerPaths.map(l => path.join(path.dirname(l.dbPath), 'initial-admin-password.txt')),
    ];
    for (const tmpDirPath of scanRecoveryTmpPaths(dataDir)) {
      stalePaths.push(tmpDirPath);
    }
    for (const sf of new Set(stalePaths)) {
      if (fs.existsSync(sf)) {
        secureDeleteAndVerify(sf, { unlinkHook: options.cleanupUnlinkHook });
      }
    }

    // 5. 所有校验与临时敏感文件清理均已确认成功后，原子移除事务状态文件
    if (options.faultInjectStateUnlink) {
      throw new RecoveryError('STATE_CLEANUP_FAILED', '模擬作業紀錄檔刪除失敗');
    }
    secureDeleteAndVerify(statePath, { unlinkHook: options.stateUnlinkHook });

    return {
      ok: true,
      mode: inspection.mode,
      username: targetUsername,
      affectedLedgers,
      skippedDisabledLedgers,
      revokedSessions,
      backupDir,
      verified: true,
      cleanupOk: true,
      startupBlocked: false,
    };
  } catch (err) {
    if (err instanceof RecoveryError && err.code === 'SIMULATED_CRASH') {
      throw err;
    }
    const isCleanupErr = err instanceof RecoveryError && (err.code === 'CLEANUP_FAILED' || err.code === 'CLEANUP_SCAN_FAILED' || err.code === 'STATE_CLEANUP_FAILED');
    const rbRes = rollbackAll(manifest, { detailed: true });
    const rolledBack = rbRes.ok;
    let stateCleared = false;
    // P1-W6: 若本身为清理失败，强制保留事务状态文件并阻断启动，绝不报可正常启动
    if (rolledBack && !isCleanupErr) {
      try {
        secureDeleteAndVerify(statePath);
        stateCleared = true;
      } catch {
        stateCleared = false;
      }
    }
    if (!stateCleared) {
      try {
        writeAtomicJsonFile(statePath, {
          ...recoveryState,
          status: isCleanupErr ? 'cleanup_failed' : (rolledBack ? 'state_cleanup_failed' : 'rollback_failed'),
          failedTargets: rbRes.failedTargets || [],
          failedAt: new Date().toISOString(),
          code: err instanceof RecoveryError ? err.code : 'RECOVERY_FAILED',
        }, 0o600);
      } catch {}
    }
    const cleanupOk = !isCleanupErr && stateCleared;
    const startupBlocked = !(rolledBack && cleanupOk);
    const msg = err instanceof RecoveryError ? err.message : `重設過程中發生錯誤: ${err.message}`;
    const code = err instanceof RecoveryError ? err.code : 'RECOVERY_FAILED';
    throw new RecoveryError(
      code,
      rolledBack && cleanupOk
        ? `${msg}（已自動還原全部資料庫至重設前的備份）`
        : `${msg}（警告：作業紀錄檔已保留以阻止啟動，請執行 rollback 或核對備份資料夾: ${backupDir}）`,
      { rolledBack: rolledBack && stateCleared, dbRolledBack: rolledBack, cleanupOk, startupBlocked, backupDir, exitCode: err.exitCode || 1 }
    );
  }
}

// W4 + P1-W4: 针对中断/回滚失败残留的 .admin-recovery-state.json 执行离线全量回滚（含 manifest 完整性、辅助文件清理、数据摘要校验）
function rollbackPendingRecovery(options = {}) {
  const dataDir = path.resolve(String(options.dataDir || ''));
  if (!dataDir) throw new RecoveryError('INVALID_DATA_DIR', '沒有指定資料夾');
  if (!checkLocalAdminPrivilege(options)) {
    throw new RecoveryError('NOT_LOCAL_ADMIN', '僅本機 Windows 管理員可執行密碼重設的還原', { exitCode: 5 });
  }
  if (isServiceRunning(options)) {
    throw new RecoveryError('SERVICE_RUNNING', '偵測到 x.erp 服務仍在執行，請先停止服務後再執行還原');
  }
  const stateInfo = readRecoveryState(dataDir);
  if (!stateInfo) {
    return { ok: true, rolledBack: false, backupDir: '', message: '未偵測到未完成的重設作業紀錄檔' };
  }
  if (!stateInfo.valid || !stateInfo.state?.manifestPath) {
    throw new RecoveryError('INVALID_RECOVERY_STATE', stateInfo.error || '重設作業紀錄檔缺少有效備份清單路徑');
  }
  const realDataDir = getRealRoot(dataDir);
  const checkManifest = validatePathWithinRoot(stateInfo.state.manifestPath, realDataDir, dataDir);
  if (!checkManifest.ok || !fs.existsSync(checkManifest.realResolved)) {
    throw new RecoveryError('MANIFEST_INVALID', '備份清單路徑無效或不在 x.erp 的資料夾內');
  }
  if (stateInfo.state.manifestSha256 && sha256File(checkManifest.realResolved) !== stateInfo.state.manifestSha256) {
    throw new RecoveryError('MANIFEST_TAMPERED', '備份清單 SHA-256 檢查失敗，已保留作業紀錄檔並拒絕還原', { rolledBack: false, backupDir: stateInfo.state.backupDir || '' });
  }
  const manifest = JSON.parse(fs.readFileSync(checkManifest.realResolved, 'utf8'));
  const rbRes = rollbackAll(manifest, { detailed: true });
  if (!rbRes.ok) {
    try {
      writeAtomicJsonFile(stateInfo.path, {
        ...stateInfo.state,
        status: 'rollback_failed',
        failedTargets: rbRes.failedTargets,
        lastRollbackAttemptAt: new Date().toISOString(),
      }, 0o600);
    } catch {}
    throw new RecoveryError('ROLLBACK_FAILED', `還原備份失敗（${rbRes.failedTargets.join(', ')}），已保留作業紀錄檔以阻止啟動（備份資料夾: ${stateInfo.state.backupDir || ''}）`, { rolledBack: false, backupDir: stateInfo.state.backupDir || '' });
  }
  // P1-W6: 回滚后仍须实际扫描并确认遗留敏感临时文件/目录全部清理成功，扫描或清理失败均保留事务状态文件并阻断启动
  const stalePaths = [path.join(dataDir, 'admin-password.txt')];
  try {
    for (const tmpDirPath of scanRecoveryTmpPaths(dataDir)) {
      stalePaths.push(tmpDirPath);
    }
  } catch (scanErr) {
    try {
      writeAtomicJsonFile(stateInfo.path, {
        ...stateInfo.state,
        status: 'cleanup_failed',
        code: 'CLEANUP_SCAN_FAILED',
        lastRollbackAttemptAt: new Date().toISOString(),
      }, 0o600);
    } catch {}
    throw new RecoveryError(
      'CLEANUP_SCAN_FAILED',
      `${scanErr.message}（資料庫已還原，但無法確認暫存密碼資料夾已全部清理，仍保留作業紀錄檔並阻止啟動）`,
      { rolledBack: false, dbRolledBack: true, cleanupOk: false, startupBlocked: true, backupDir: stateInfo.state.backupDir || '' }
    );
  }
  for (const sf of new Set(stalePaths)) {
    if (fs.existsSync(sf)) {
      try {
        secureDeleteAndVerify(sf, { unlinkHook: options.cleanupUnlinkHook });
      } catch (cleanupErr) {
        try {
          writeAtomicJsonFile(stateInfo.path, {
            ...stateInfo.state,
            status: 'cleanup_failed',
            code: 'CLEANUP_FAILED',
            lastRollbackAttemptAt: new Date().toISOString(),
          }, 0o600);
        } catch {}
        throw new RecoveryError(
          'CLEANUP_FAILED',
          `${cleanupErr.message}（資料庫已還原，但因暫存密碼檔案清理失敗仍保留作業紀錄檔並阻止啟動）`,
          { rolledBack: false, dbRolledBack: true, cleanupOk: false, startupBlocked: true, backupDir: stateInfo.state.backupDir || '' }
        );
      }
    }
  }
  secureDeleteAndVerify(stateInfo.path);
  return {
    ok: true,
    rolledBack: true,
    cleanupOk: true,
    startupBlocked: false,
    backupDir: stateInfo.state.backupDir || '',
    restoredCount: Array.isArray(manifest.files) ? manifest.files.length : 0,
    verified: true,
  };
}

function sanitizeKvValue(val) {
  return String(val === undefined || val === null ? '' : val).replace(/[\r\n]+/g, ' ').trim();
}

function formatInspectKv(res) {
  const lines = [
    `OK=${res.ok ? '1' : '0'}`,
    `HAS_EXISTING_DATA=${res.hasExistingData ? '1' : '0'}`,
    `MODE=${sanitizeKvValue(res.mode)}`,
    `MIN_PWD_LEN=${res.minPwdLen}`,
    `DEFAULT_USER=${sanitizeKvValue(res.defaultUsername)}`,
    `ACTIVE_ADMINS=${sanitizeKvValue(res.activeAdmins.map(a => a.username).join(','))}`,
    `DISABLED_ADMINS=${sanitizeKvValue(res.disabledAdmins.map(a => a.username).join(','))}`,
    `INTEGRITY_OK=${res.integrityOk ? '1' : '0'}`,
    `PENDING_RECOVERY=${res.pendingRecovery && res.pendingRecovery.exists ? '1' : '0'}`,
    `ERROR=${sanitizeKvValue(res.errors.join('；'))}`,
  ];
  const summary = [];
  if (!res.hasExistingData) {
    summary.push('沒有偵測到現有資料。');
  } else {
    summary.push(`資料模式：${res.mode === 'portal' ? '多家公司' : '單一公司'}`);
    summary.push(`公司：${res.ledgers.map(l => `${l.name}(${l.code}${l.enabled ? '' : ',已停用'})`).join('、') || '無'}`);
    if (res.activeAdmins.length) {
      summary.push('可重設的管理員：' + res.activeAdmins.map(a => `${a.username}（影響：${a.affectedLedgers.join('/')}，舊的登入狀態 ${a.sessionCount} 筆）`).join('；'));
    } else {
      summary.push('可重設的管理員：無（所有管理員可能都已停用或資料庫異常）');
    }
    if (res.disabledAdmins.length) {
      summary.push('已停用管理員（不會自動重新啟用）：' + res.disabledAdmins.map(a => `${a.username}[${a.ledgers.join('/')}]`).join('；'));
    }
    if (res.activeAdmins.some(a => a.disabledLedgers && a.disabledLedgers.length)) {
      const notes = res.activeAdmins
        .filter(a => a.disabledLedgers.length)
        .map(a => `${a.username} 在 ${a.disabledLedgers.join('/')} 中已停用，重設時會保持停用`);
      summary.push('提示：' + notes.join('；'));
    }
    summary.push('安全說明：重設前會自動備份。只更改所選管理員的密碼並讓舊的登入失效，其他帳號、角色、商品、單據、庫存、附件和備份都會保留。');
    if (res.errors.length) summary.push('檢查異常：' + res.errors.join('；'));
  }
  lines.push(`SUMMARY_COUNT=${summary.length}`);
  summary.forEach((s, i) => lines.push(`SUMMARY_${i + 1}=${sanitizeKvValue(s)}`));
  return lines.join('\n') + '\n';
}

function formatApplyKv(res) {
  return [
    `OK=${res.ok ? '1' : '0'}`,
    `MODE=${sanitizeKvValue(res.mode)}`,
    `USERNAME=${sanitizeKvValue(res.username)}`,
    `AFFECTED_LEDGERS=${sanitizeKvValue((res.affectedLedgers || []).join(','))}`,
    `SKIPPED_DISABLED_LEDGERS=${sanitizeKvValue((res.skippedDisabledLedgers || []).join(','))}`,
    `REVOKED_SESSIONS=${res.revokedSessions || 0}`,
    `BACKUP_DIR=${sanitizeKvValue(res.backupDir)}`,
    `VERIFIED=${res.verified ? '1' : '0'}`,
    `ROLLED_BACK=${res.rolledBack ? '1' : '0'}`,
    `CLEANUP_OK=${res.cleanupOk === false ? '0' : '1'}`,
    `STARTUP_BLOCKED=${res.startupBlocked ? '1' : '0'}`,
    `CODE=${sanitizeKvValue(res.code || '')}`,
    `ERROR=${sanitizeKvValue(res.error || '')}`,
  ].join('\n') + '\n';
}

function hasForbiddenPasswordArg(argv) {
  return argv.some(a => FORBIDDEN_ARGV_FLAGS.some(f => a === f || a.startsWith(f + '=')));
}

function parseCliArgs(argv) {
  const cmd = argv[0] || '';
  const opts = { format: 'json', confirmLocalAdmin: false, passwordStdin: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data' && argv[i + 1]) opts.dataDir = argv[++i];
    else if (a === '--username' && argv[i + 1]) opts.username = argv[++i];
    else if (a === '--actor' && argv[i + 1]) opts.actor = argv[++i];
    else if (a === '--app-dir' && argv[i + 1]) opts.appDir = argv[++i];
    else if (a === '--format' && argv[i + 1]) opts.format = argv[++i];
    else if (a === '--json') opts.format = 'json';
    else if (a === '--confirm-local-admin') opts.confirmLocalAdmin = true;
    else if (a === '--password-stdin') opts.passwordStdin = true;
  }
  return { cmd, opts };
}

function runCli(argv = process.argv.slice(2)) {
  if (hasForbiddenPasswordArg(argv)) {
    const errObj = { ok: false, code: 'PASSWORD_VIA_ARGV_FORBIDDEN', error: '不可透過命令列參數傳遞密碼，請使用 --password-stdin 安全輸入', rolledBack: false, backupDir: '' };
    process.stdout.write(JSON.stringify(errObj) + '\n');
    process.exitCode = 2;
    return;
  }

  const { cmd, opts } = parseCliArgs(argv);
  const writeOut = (obj, isInspect = false) => {
    if (opts.format === 'kv') {
      process.stdout.write(isInspect ? formatInspectKv(obj) : formatApplyKv(obj));
    } else {
      process.stdout.write(JSON.stringify(obj) + '\n');
    }
  };

  try {
    if (cmd === 'inspect') {
      if (!opts.dataDir) throw new RecoveryError('INVALID_DATA_DIR', '請用 --data 指定資料夾');
      const full = inspectDataDir(opts.dataDir);
      const pub = publicInspectResult(full);
      writeOut(pub, true);
      process.exitCode = 0;
      return;
    }
    if (cmd === 'apply') {
      if (!opts.passwordStdin) {
        throw new RecoveryError('STDIN_REQUIRED', '必須使用 --password-stdin 透過標準輸入安全傳入新密碼');
      }
      const rawStdin = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '').replace(/[\r\n]+$/, '');
      const res = applyAdminRecovery({
        dataDir: opts.dataDir,
        username: opts.username || 'admin',
        password: rawStdin,
        actor: opts.actor || 'local-admin',
        appDir: opts.appDir || '',
        confirmLocalAdmin: opts.confirmLocalAdmin,
      });
      writeOut(res, false);
      process.exitCode = 0;
      return;
    }
    if (cmd === 'rollback') {
      if (!opts.dataDir) throw new RecoveryError('INVALID_DATA_DIR', '請用 --data 指定資料夾');
      const res = rollbackPendingRecovery({ dataDir: opts.dataDir, appDir: opts.appDir || '' });
      writeOut(res, false);
      process.exitCode = 0;
      return;
    }
    throw new RecoveryError('UNKNOWN_COMMAND', '用法: win-admin-recovery.js <inspect|apply|rollback> --data <dir> [--format json|kv]');
  } catch (e) {
    const errObj = {
      ok: false,
      code: e instanceof RecoveryError ? e.code : 'ERROR',
      error: e.message || String(e),
      rolledBack: e instanceof RecoveryError ? !!e.rolledBack : false,
      cleanupOk: e instanceof RecoveryError && e.cleanupOk !== undefined ? !!e.cleanupOk : (e instanceof RecoveryError ? e.code !== 'CLEANUP_FAILED' && e.code !== 'STATE_CLEANUP_FAILED' : false),
      startupBlocked: e instanceof RecoveryError && e.startupBlocked !== undefined ? !!e.startupBlocked : true,
      backupDir: e instanceof RecoveryError ? (e.backupDir || '') : '',
    };
    writeOut(errObj, false);
    process.exitCode = e instanceof RecoveryError ? e.exitCode : 1;
  }
}

if (require.main === module) {
  runCli();
}

module.exports = {
  RECOVERY_MIN_PWD_FLOOR,
  RECOVERY_STATE_FILENAME,
  getRecoveryStatePath,
  getRecoveryMinPwdLen,
  validatePathWithinRoot,
  relocateCompanyDirWithConfirmation: ledgerPaths.relocateCompanyDirWithConfirmation,
  restrictPathToAdminOnly,
  verifyPathAdminOnlyAcl,
  computeDbStateDigest,
  secureDeleteAndVerify,
  hashPwd,
  checkPwd,
  RecoveryError,
  inspectDataDir,
  publicInspectResult,
  checkLocalAdminPrivilege,
  verifyServiceAndPermissions,
  createConsistentBackup,
  rollbackAll,
  rollbackPendingRecovery,
  applyAdminRecovery,
  formatInspectKv,
  formatApplyKv,
  hasForbiddenPasswordArg,
};
