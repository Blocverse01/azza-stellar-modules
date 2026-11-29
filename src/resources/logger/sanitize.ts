export const REDACTED_LOG_VALUE = '[REDACTED]';

/**
 * Exact keys (case-insensitive), `question_*` prefixes, camelCase aliases,
 * and *-key/*-secret/*-token suffixes. Values are replaced with `[REDACTED]`.
 */
export const SENSITIVE_LOG_KEYS = [
    'aesKeyBuffer',
    'initialVectorBuffer',
    'decryptedBody',
    'decryptedFlowDataExchange',
    'pin',
    'transaction_pin',
    'confirm_transaction_pin',
    'new_transaction_pin',
    'confirm_pin',
    'question_*',
    'answer',
    'recovery_answer',
    'recovery_answers',
    'flow_token',
    'user_id',
    'transactionPinHash',
    'kycDocumentNumber',
    'additionalKycIdNumber',
    'kycDateOfBirth',
    'dateOfBirth',
    'dob',
    'bvn',
    'accountNumber',
    'debitAccountNumber',
    'creditAccountNumber',
    'authorization',
    'proxy-authorization',
    'cookie',
    'set-cookie',
    'x-api-key',
    'api-key',
    'private-key',
    'signature',
    'secret',
    'password',
    '_header',
    'mnemonic',
    'seedPhrase',
] as const;

const SENSITIVE_KEY_SUFFIXES = [
    '-key',
    '-secret',
    '-password',
    '-token',
    '-mnemonic',
    '-phrase',
    '-signature',
] as const;

const SENSITIVE_EXACT_KEYS = new Set(
    SENSITIVE_LOG_KEYS.filter((key) => !key.endsWith('*')).map((key) => key.toLowerCase())
);

const SENSITIVE_KEY_PREFIXES = SENSITIVE_LOG_KEYS.filter((key) => key.endsWith('*')).map((key) =>
    key.slice(0, -1).toLowerCase()
);

const LOG_METHODS = ['debug', 'info', 'warn', 'error', 'log'] as const;

function canonicalizeLogKey(name: string): string {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
        .replace(/_/g, '-')
        .toLowerCase();
}

export function isSensitiveLogKey(key: string): boolean {
    const normalized = key.toLowerCase();
    if (SENSITIVE_EXACT_KEYS.has(normalized)) {
        return true;
    }
    if (SENSITIVE_KEY_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
        return true;
    }

    const canonical = canonicalizeLogKey(key);
    if (SENSITIVE_EXACT_KEYS.has(canonical) || canonical === 'mnemonic') {
        return true;
    }
    return SENSITIVE_KEY_SUFFIXES.some((suffix) => canonical.endsWith(suffix));
}

function isBinaryPayload(value: unknown): boolean {
    return (
        (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) ||
        value instanceof ArrayBuffer ||
        ArrayBuffer.isView(value)
    );
}

function sanitizeValue(value: unknown, seen: WeakSet<object>): unknown {
    if (value == null || typeof value !== 'object') {
        return value;
    }

    if (isBinaryPayload(value)) {
        return REDACTED_LOG_VALUE;
    }

    if (value instanceof Date) {
        return value;
    }

    if (seen.has(value)) {
        return '[Circular]';
    }
    seen.add(value);

    if (Array.isArray(value)) {
        return value.map((item) => sanitizeValue(item, seen));
    }

    if (value instanceof Error) {
        return sanitizeError(value, seen);
    }

    return sanitizeOwnProps(value, seen, new Set());
}

function sanitizeOwnProps(
    value: object,
    seen: WeakSet<object>,
    skip: Set<string>
): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
        if (skip.has(key)) {
            continue;
        }
        sanitized[key] = isSensitiveLogKey(key) ? REDACTED_LOG_VALUE : sanitizeValue(nested, seen);
    }
    return sanitized;
}

function sanitizeError(value: Error, seen: WeakSet<object>): Record<string, unknown> {
    // message/stack are non-enumerable; Object.entries would drop them.
    // AxiosError.request is a ClientRequest — walking it serializes the raw HTTP header block.
    const sanitized: Record<string, unknown> = {
        name: value.name,
        message: value.message,
        stack: value.stack,
        ...sanitizeOwnProps(value, seen, new Set(['name', 'message', 'stack', 'cause', 'request'])),
    };

    if (value.cause !== undefined) {
        sanitized.cause = sanitizeValue(value.cause, seen);
    }

    return sanitized;
}

export function sanitizeLogMetadata<T>(value: T): T {
    return sanitizeValue(value, new WeakSet()) as T;
}

function invokeWithoutTrailingUndefined(
    original: (...args: unknown[]) => unknown,
    args: unknown[]
) {
    while (args.length > 0 && args[args.length - 1] === undefined) {
        args.pop();
    }
    return original(...args);
}

function sanitizeMessageArg(message: unknown): unknown {
    if (message != null && typeof message === 'object') {
        return sanitizeLogMetadata(message);
    }
    return message;
}

function wrapLogMethod(original: (...args: unknown[]) => unknown, isLog: boolean) {
    if (!isLog) {
        return (message: unknown, context?: unknown, ...rest: unknown[]) =>
            invokeWithoutTrailingUndefined(original, [
                sanitizeMessageArg(message),
                context === undefined ? context : sanitizeLogMetadata(context),
                ...rest,
            ]);
    }

    // Logtail.log(message, level, context). Some sinks use log(message, context).
    return (message: unknown, levelOrContext?: unknown, context?: unknown, ...rest: unknown[]) => {
        if (levelOrContext !== undefined && typeof levelOrContext === 'object') {
            return invokeWithoutTrailingUndefined(original, [
                sanitizeMessageArg(message),
                sanitizeLogMetadata(levelOrContext),
                context,
                ...rest,
            ]);
        }

        return invokeWithoutTrailingUndefined(original, [
            sanitizeMessageArg(message),
            levelOrContext,
            context === undefined ? context : sanitizeLogMetadata(context),
            ...rest,
        ]);
    };
}

export function applyLogSanitizer<T extends object>(logger: T): T {
    for (const method of LOG_METHODS) {
        const current = Reflect.get(logger, method);
        if (typeof current !== 'function') {
            continue;
        }

        Reflect.set(logger, method, wrapLogMethod(current.bind(logger), method === 'log'));
    }

    return logger;
}
