// WP-N2-R3: types declared in another module and RE-EXPORTED, as an integration would (synthetic).
import type Database from "better-sqlite3";
type Base = Omit<Database.Database, "close">;
export type LedgerDb = Base;
export type Picked = Pick<Database.Database, "exec" | "prepare">;
