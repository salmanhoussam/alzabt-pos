import type Database from 'better-sqlite3';
type LedgerDb = Omit<Database.Database, 'close'>;
type Alias = Database.Database;
type PartialDb = Pick<Database.Database, 'prepare'>;
type IntersectionDb = Database.Database & { marker: string };
interface ExtendedDb extends Database.Database { marker: string }
export function a(db: Database.Database, sql: string) { return db.prepare(sql); }
export function b(db: LedgerDb, sql: string) { return db.prepare(sql); }
export function c(db: Alias, sql: string) { return db.prepare(sql); }
export function d(db: PartialDb, sql: string) { return db.prepare(sql); }
export function e(db: IntersectionDb, sql: string) { return db.prepare(sql); }
export function f(db: ExtendedDb, sql: string) { return db.prepare(sql); }
export function g(db: Database.Database, sql: string) { return db['prepare'](sql); }
export function h(db: Database.Database, sql: string) { const fn = db.prepare; return fn(sql); }
