import { Data } from 'effect';
import { z } from 'zod';

export class DatabaseError extends Data.TaggedError('DatabaseError')<{
    readonly operation: string;
    readonly table: string;
    readonly originalError: Error;
}> {}

export class ResourceNotFoundError extends Data.TaggedError('ResourceNotFoundError')<{
    readonly context: unknown;
    readonly message: string;
    readonly resourceType: string;
}> {}

export class InvalidPayloadError extends Data.TaggedError('InvalidPayloadError')<{
    readonly type: 'input' | 'output';
    readonly request: string;
    readonly issues: z.ZodIssue[];
    message: string;
}> {}

export class DuplicateActionError extends Data.TaggedError('DuplicateActionError')<{
    readonly context: unknown;
    readonly message: string;
    readonly action: string;
}> {}

// Error constructors for convenience
export const createDatabaseError = (operation: string, table: string, originalError: Error) =>
    new DatabaseError({
        operation,
        table,
        originalError,
    });