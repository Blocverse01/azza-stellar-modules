import { pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const blockradarSavedBeneficiaries = pgTable(
    'blockradar_saved_beneficiaries',
    {
        id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
        userId: text('user_id').notNull(),
        currency: text().$type<'USD' | 'CAD' | 'GBP'>().notNull(),
        nickname: text().notNull(),
        accountHolderName: text('account_holder_name').notNull(),
        accountLast4: text('account_last4').notNull(),
        fingerprint: text().notNull(),
        sealedDetails: text('sealed_details').notNull(),
        createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
        updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
    },
    (table) => [
        uniqueIndex('blockradar_saved_beneficiaries_user_nickname_uidx').on(
            table.userId,
            table.currency,
            table.nickname
        ),
        uniqueIndex('blockradar_saved_beneficiaries_user_fingerprint_uidx').on(
            table.userId,
            table.currency,
            table.fingerprint
        ),
    ]
);

export type BlockradarSavedBeneficiary = typeof blockradarSavedBeneficiaries.$inferSelect;
