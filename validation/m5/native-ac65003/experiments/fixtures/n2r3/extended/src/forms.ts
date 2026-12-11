// WP-N2-R3 extended receiver/access-form fixture (synthetic; typechecked, never executed).
// Every line that must produce a finding carries a marker comment "// expect: <kind>"; every other line must not.
// Markers are comments, so the scanner never sees them. Abu Hussein, 2026-12-10.
import type Database from "better-sqlite3";
import type { LedgerDb, Picked } from "./types";
declare const sql: string; declare const k: "prepare" | "exec"; declare const db: Database.Database;

// ---- receiver types resolved by the checker
export function viaAlias(d: LedgerDb) { return d.prepare(sql); } // expect: computed-sql
export function viaPick(d: Picked) { d.exec(sql); } // expect: computed-sql
export function viaGeneric<T extends Database.Database>(d: T) { return d.pragma(sql); } // expect: computed-sql
interface Wider extends Omit<Database.Database, "close"> { tag: string }
export function viaExtendedOmit(d: Wider) { return d.prepare(sql); } // expect: computed-sql
export function viaUnion(d: Database.Database | undefined) { return d?.prepare(sql); } // expect: computed-sql
export function viaNonNull(d: Database.Database | null) { return d!.prepare(sql); } // expect: computed-sql
export function viaParens(d: Database.Database) { return (d).exec(sql); } // expect: computed-sql
export function viaTemplate(d: Database.Database, t: string) { return d.prepare(`SELECT * FROM ${t}`); } // expect: computed-sql

// ---- access forms
export function bracketLiteral() { return db["prepare"](sql); } // expect: computed-sql
export function bracketComputed() { return db[k](sql); } // expect: dynamic-member
export function detached() { const fn = db.prepare; return fn(sql); } // expect: sql-method-escape
export function destructured() { const { prepare } = db; return prepare(sql); } // expect: sql-method-escape
export function destructuredRenamed() { const { exec: run } = db; return run(sql); } // expect: sql-method-escape
export function bound() { return db.prepare.bind(db)(sql); } // expect: sql-method-escape
export function called() { return db.exec.call(db, sql); } // expect: sql-method-escape
export function passed(f: (s: string) => unknown) { return f; }
export const passedAsValue = passed(db.pragma); // expect: sql-method-escape

// ---- structural and untyped receivers
interface Runner { prepare(source: string): unknown }
export function structural(r: Runner) { return r.prepare(sql); } // expect: computed-sql
export function untyped(x: any) { return x.exec(sql); } // expect: untyped-sql-receiver

// ---- negatives: none of these may produce a finding
export function literal() { return db.prepare("SELECT 1"); }
export function literalTemplate() { return db.exec(`CREATE TABLE t(v)`); }
export function regex(s: string) { return /a/.exec(s); }
export function regexVar(re: RegExp, s: string) { return re.exec(s); }
class Oven { prepare(recipe: number): number { return recipe; } }
export function unrelated(o: Oven, n: number) { return o.prepare(n); }
export function untypedLiteral(x: any) { return x.exec("SELECT 1"); }
// db.prepare(sql) inside a comment is not code
export function noArgs() { return db.pragma; } // expect: sql-method-escape
