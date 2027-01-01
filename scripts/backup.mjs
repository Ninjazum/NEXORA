// npm run backup                 → backup of the data folder (secrets stay encrypted, master key NOT included)
// npm run backup -- --with-key   → migration bundle INCLUDING the master key (for moving NEXORA to a VPS) — keep it private!
// Safe while NEXORA is running (SQLite VACUUM INTO gives a consistent snapshot).
process.env.NEXORA_QUIET = "1";
const withKey = process.argv.includes("--with-key");
const { createBackup } = await import("../server/core/backup.js");
const b = createBackup({ label: withKey ? "migration" : "manual", withKey });
console.log(`\n  Backup: ${b.dir}\n  ${b.files.length} файла · ${(b.size / 1048576).toFixed(2)} MB${b.includesMasterKey ? "\n  ⚠ Съдържа master key — пренасяй само по сигурен канал (scp/SSH) и изтрий копието после." : "\n  Master key НЕ е включен — пази го отделно (Защита › Master key)."}\n`);
process.exit(0);
