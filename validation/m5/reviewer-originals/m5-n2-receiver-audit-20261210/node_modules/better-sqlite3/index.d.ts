declare namespace Database { interface Database { prepare(sql: string): unknown; close(): void } }
declare const Database: { new(path: string): Database.Database };
export = Database;
