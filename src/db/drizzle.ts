import env from '@/constants/env';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

export const pool = new Pool({
    connectionString: env.POSTGRES_DATABASE_URL,
    // street_notes / megapot_ww enums live outside public. Unqualified casts fail
    // when search_path is "$user", public. Keep public first. Do NOT add incentives
    // — it has its own campaign_status enum with different values.
    options: '-c search_path=public,street_notes,megapot_ww',
});

pool.on('connect', (client) => {
    client.query('SET search_path TO public, street_notes, megapot_ww');
});

export const db = drizzle(pool);

/** For one-off scripts: release pool connections so the process can exit. */
export async function closeDb(): Promise<void> {
    await pool.end();
}