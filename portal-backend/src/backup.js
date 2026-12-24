import fs from 'node:fs';
import path from 'node:path';

/**
 * Online atomic SQLite daily backup manager using SQLite's `VACUUM INTO`.
 * Keeps the most recent `keepDays` daily backup files in `<dbDir>/backups/`.
 */
export class BackupManager {
  constructor(db, dbPath, keepDays = 7) {
    this.db = db;
    this.dbPath = dbPath;
    this.backupDir = path.join(path.dirname(dbPath), 'backups');
    this.keepDays = keepDays;
    this.lastBackupFile = null;
    this.lastBackupAt = null;
  }

  dateStamp(now = new Date()) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  runBackup({ force = false } = {}) {
    fs.mkdirSync(this.backupDir, { recursive: true });
    const stamp = this.dateStamp();
    const targetName = force ? `portal-${stamp}-${Date.now()}.db` : `portal-${stamp}.db`;
    const targetPath = path.join(this.backupDir, targetName);

    if (!force && fs.existsSync(targetPath)) {
      const stat = fs.statSync(targetPath);
      this.lastBackupFile = targetName;
      this.lastBackupAt = stat.mtimeMs;
      return { created: false, file: targetName, path: targetPath, size: stat.size, at: stat.mtimeMs };
    }

    const escaped = targetPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
    this.pruneOldBackups();

    const stat = fs.statSync(targetPath);
    this.lastBackupFile = targetName;
    this.lastBackupAt = stat.mtimeMs;
    return { created: true, file: targetName, path: targetPath, size: stat.size, at: stat.mtimeMs };
  }

  pruneOldBackups() {
    if (!fs.existsSync(this.backupDir)) return;
    const files = fs
      .readdirSync(this.backupDir)
      .filter((f) => /^portal-\d{4}-\d{2}-\d{2}.*\.db$/.test(f))
      .map((f) => ({ name: f, full: path.join(this.backupDir, f), mtime: fs.statSync(path.join(this.backupDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);

    for (const old of files.slice(this.keepDays)) {
      try {
        fs.unlinkSync(old.full);
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  listBackups() {
    if (!fs.existsSync(this.backupDir)) return [];
    return fs
      .readdirSync(this.backupDir)
      .filter((f) => /^portal-\d{4}-\d{2}-\d{2}.*\.db$/.test(f))
      .map((f) => {
        const st = fs.statSync(path.join(this.backupDir, f));
        return { file: f, size: st.size, at: st.mtimeMs };
      })
      .sort((a, b) => b.at - a.at);
  }
}
