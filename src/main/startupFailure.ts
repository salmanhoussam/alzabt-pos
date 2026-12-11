/**
 * Startup failure: what went wrong opening the ledger, and what the merchant is told.
 *
 * Pure (no Electron import) so every message is unit-tested. main.ts shows the result in a native
 * error box and exits; the till never opens on a ledger it could not open correctly, and never
 * replaces it with a new empty one.
 *
 * The message deliberately contains no stack trace and no file path — only a short code that support
 * can match against the local log (<userData>/logs/alzabt-pos.log), plus the version and build.
 */
import { BackupError } from "../persistence/backup";
import { MigrationMismatchError, SchemaNewerThanAppError } from "../persistence/db";
import { M22_PREFLIGHT_MARKERS } from "../persistence/migrations";
import { LedgerMissingError, LedgerRestorePendingError } from "./ledgerGuard";
import { RestoreHaltedError } from "./restoreStartup";

export type StartupFailureCode =
  | "DB_NEWER_THAN_APP"
  | "DB_MIGRATION_MISMATCH"
  /**
   * R3a (2026-12-11): migration 22's preflight refused this ledger (a number or counter outside the
   * original series, or a counter behind its issued numbers / missing). Recognised ONLY by the stable
   * markers that begin those messages (M22_PREFLIGHT_MARKERS), never by free text.
   */
  | "DB_UPGRADE_NEEDS_MAINTENANCE"
  | "DB_CORRUPT"
  | "DB_UNAVAILABLE"
  | "LEDGER_MISSING"
  | "BACKUP_FAILED"
  /** A backup restore could neither be finished nor undone, or is still undecided. */
  | "RESTORE_INCOMPLETE"
  | "STARTUP_FAILED";

const SQLITE_CORRUPT = new Set(["SQLITE_CORRUPT", "SQLITE_NOTADB"]);
const UNAVAILABLE = new Set(["SQLITE_CANTOPEN", "SQLITE_READONLY", "SQLITE_BUSY", "SQLITE_IOERR", "SQLITE_FULL", "EACCES", "EPERM", "EBUSY", "ENOSPC", "EROFS"]);

function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

/** True only when the error's message BEGINS with one of migration 22's preflight markers. */
export function isM22PreflightRefusal(err: unknown): boolean {
  const message = (err as { message?: unknown } | null)?.message;
  if (typeof message !== "string") return false;
  return Object.values(M22_PREFLIGHT_MARKERS).some((marker) => message.startsWith(marker));
}

export function classifyStartupError(err: unknown): StartupFailureCode {
  if (err instanceof SchemaNewerThanAppError) return "DB_NEWER_THAN_APP";
  if (err instanceof MigrationMismatchError) return "DB_MIGRATION_MISMATCH";
  if (err instanceof LedgerMissingError) return "LEDGER_MISSING";
  if (err instanceof BackupError) return "BACKUP_FAILED";
  if (err instanceof RestoreHaltedError || err instanceof LedgerRestorePendingError) return "RESTORE_INCOMPLETE";
  if (isM22PreflightRefusal(err)) return "DB_UPGRADE_NEEDS_MAINTENANCE";
  const code = codeOf(err);
  if (SQLITE_CORRUPT.has(code) || code.startsWith("SQLITE_CORRUPT")) return "DB_CORRUPT";
  if (UNAVAILABLE.has(code) || code.startsWith("SQLITE_IOERR") || code.startsWith("SQLITE_CANTOPEN")) return "DB_UNAVAILABLE";
  return "STARTUP_FAILED";
}

const DETAIL: Record<StartupFailureCode, { en: string; ar: string }> = {
  DB_NEWER_THAN_APP: {
    en: "The database was created by a newer version of Alzabt POS. Install that version again.",
    ar: "قاعدة البيانات أُنشئت بنسخة أحدث من Alzabt POS. ثبّت تلك النسخة من جديد.",
  },
  DB_MIGRATION_MISMATCH: {
    en: "The database does not match this version of Alzabt POS.",
    ar: "قاعدة البيانات لا تطابق هذه النسخة من Alzabt POS.",
  },
  // Management wording, 2026-12-11. It deliberately does NOT say the data was unmodified or that an older
  // version can open the ledger: migration 22 itself rolls back, but an earlier pending migration of the
  // same start may already have committed, and older-version behaviour has not been verified.
  DB_UPGRADE_NEEDS_MAINTENANCE: {
    en: "This shop's records require maintenance before they can be opened with this version. The database upgrade was not completed.",
    ar: "تحتاج سجلات هذا المحل إلى صيانة قبل فتحها بهذه النسخة. لم تكتمل ترقية قاعدة البيانات.",
  },
  DB_CORRUPT: {
    en: "The database file appears to be damaged. A backup can be restored by support.",
    ar: "يبدو أن ملف قاعدة البيانات تالف. يمكن للدعم استرجاع نسخة احتياطية.",
  },
  DB_UNAVAILABLE: {
    en: "The database file could not be opened (it may be in use, read-only, or the disk is full).",
    ar: "تعذّر فتح ملف قاعدة البيانات (قد يكون مستخدماً أو للقراءة فقط، أو أن القرص ممتلئ).",
  },
  LEDGER_MISSING: {
    en: "The sales database is missing from its folder. A new empty one was NOT created.",
    ar: "ملف قاعدة بيانات المبيعات غير موجود في مكانه. لم يتم إنشاء ملف جديد فارغ.",
  },
  BACKUP_FAILED: {
    en: "A safety backup could not be made before updating the database, so the update was not applied.",
    ar: "تعذّر إنشاء نسخة احتياطية قبل تحديث قاعدة البيانات، لذلك لم يُطبَّق التحديث.",
  },
  RESTORE_INCOMPLETE: {
    en: "A backup restore could not be finished or undone safely, so the till was not opened. Nothing was deleted: the data from before the restore is kept in the program's restore folder.",
    ar: "تعذّر إكمال استعادة النسخة الاحتياطيّة أو التراجع عنها بأمان، لذلك لم يُفتح البرنامج. لم يُحذف شيء: البيانات التي كانت قبل الاستعادة محفوظة في مجلّد الاستعادة داخل بيانات البرنامج.",
  },
  STARTUP_FAILED: {
    en: "An unexpected error occurred while starting.",
    ar: "حدث خطأ غير متوقع أثناء التشغيل.",
  },
};

export interface StartupFailureMessage {
  readonly title: string;
  readonly body: string;
}

export function startupFailureMessage(code: StartupFailureCode, buildLabel: string): StartupFailureMessage {
  const d = DETAIL[code];
  // 🔴 "NOT MODIFIED" IS FALSE MID-RESTORE: files were moved aside. That case says what IS true
  // (nothing was deleted, and where the old data is) instead of reusing the generic reassurance.
  const restore = code === "RESTORE_INCOMPLETE";
  // R3a: the maintenance case does not repeat "not modified" either (see DETAIL above). Only migration 22's
  // own rollback is proven (tests C2/RB); earlier pending migrations of the same start commit separately.
  const omitNotModified = restore || code === "DB_UPGRADE_NEEDS_MAINTENANCE";
  return {
    title: "Alzabt POS — cannot start",
    body: [
      "Alzabt POS could not open its local database.",
      ...(omitNotModified ? [] : ["Your sales data was not modified."]),
      d.en,
      "Please contact support.",
      "",
      "تعذّر على Alzabt POS فتح قاعدة البيانات المحلية.",
      ...(omitNotModified ? [] : ["لم يتم تعديل بيانات المبيعات."]),
      d.ar,
      "يرجى التواصل مع الدعم.",
      "",
      `Code: ${code}`,
      buildLabel,
    ].join("\n"),
  };
}
