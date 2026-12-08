import { connect, migrate } from "@cuewright/db";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const sql = connect(url, { max: 1, app: "migrate" });
const applied = await migrate(sql);
console.log(applied.length ? `applied ${applied.length} migration(s)` : "schema up to date");
await sql.end();
