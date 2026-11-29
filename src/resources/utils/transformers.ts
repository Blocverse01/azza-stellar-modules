function snakeToCamel(str: string): string {
    return str.replace(/(_\w)/g, (matches) => matches[1].toUpperCase());
}

export function transformKeysToCamelCase(obj: any): any {
    if (Array.isArray(obj)) {
        return obj.map(transformKeysToCamelCase);
    } else if (obj && typeof obj === 'object') {
        return Object.keys(obj).reduce((result, key) => {
            const camelKey = snakeToCamel(key);
            result[camelKey] = transformKeysToCamelCase(obj[key]);
            return result;
        }, {} as any);
    }
    return obj; // Primitive types like string, number, etc., are returned as-is
}

export const capitalize = (str: string): string => {
    return str.charAt(0).toUpperCase() + str.toLowerCase().slice(1);
};

export const truncate = (str: string, maxLength: number): string => {
    // Truncate text in the middle
    if (str.length > maxLength) {
        const breakpoint = maxLength / 2;
        return str.slice(0, breakpoint) + '...' + str.slice(str.length - breakpoint);
    }
    return str;
};

/**
 * Expand IEEE `Number#toString` scientific notation to a plain decimal string
 * so callers can clip fractional digits without splitting the mantissa
 * (`'3.0844800000000004e-7'` must not become `3.08448`).
 */
function toPlainDecimalString(num: number): string {
    const raw = num.toString();
    const match = raw.match(/^([+-]?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i);
    if (!match) return raw;
    const sign = match[1] === '-' ? '-' : '';
    const intPart = match[2];
    const fracPart = match[3] ?? '';
    const exp = Number(match[4]);
    const digits = `${intPart}${fracPart}`;
    const pointIndex = intPart.length + exp;
    if (pointIndex <= 0) {
        return `${sign}0.${'0'.repeat(-pointIndex)}${digits}`;
    }
    if (pointIndex >= digits.length) {
        return `${sign}${digits}${'0'.repeat(pointIndex - digits.length)}`;
    }
    return `${sign}${digits.slice(0, pointIndex)}.${digits.slice(pointIndex)}`;
}

// Truncates via the number's decimal string representation rather than
// multiply-then-truncate: `num * 10 ** decimals` can land just under the
// intended integer under IEEE-754 (e.g. 0.505415 * 1e6 === 505414.99999999994),
// silently dropping a whole unit. This keeps clipping idempotent — clipping an
// already-clipped value is a true no-op. Scientific toString is expanded first
// so magnitude is preserved (live Base gas 0.0000003024 * 1.02).
export const clipDecimal = (num: number, decimals: number): number => {
    if (!Number.isFinite(num)) return num;

    const [whole, fraction = ''] = toPlainDecimalString(num).split('.');
    if (fraction.length <= decimals) return num;

    return Number(`${whole}.${fraction.slice(0, decimals)}`);
};

export const toTitleCase = (input: string): string => {
    return input
        .trim() // Remove leading/trailing spaces
        .split(/\s+/) // Split by spaces (handles multiple spaces)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(' ');
};

export const isNonEmptyString = (val: unknown): val is string =>
    typeof val === 'string' && val.trim() !== '';

export const arrangeNameAlphabetically = (name: string): string => {
    return name
        .split(' ')
        .sort((a, b) => a.localeCompare(b))
        .join(' ');
};

export const removeExcessSpaces = (name: string): string => {
    return name
        .split(' ')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
        .join(' ');
};

export const getFirstWord = (value: string, separator: string): string => {
    return value.split(separator)[0];
};

export interface MaskOptions {
    /** The character to use for masking (default: '*') */
    maskChar?: string;
    /** Number of characters to show at the start (default: 0) */
    showStart?: number;
    /** Number of characters to show at the end (default: 0) */
    showEnd?: number;
    /** Specific positions to mask (0-indexed). If provided, only these positions will be masked */
    positions?: number[];
}

export const maskString = (value: string, options: MaskOptions = {}): string => {
    const { maskChar = '*', showStart = 0, showEnd = 0, positions } = options;

    if (!value || value.length === 0) {
        return value;
    }

    // If specific positions are provided, mask only those positions
    if (positions && positions.length > 0) {
        return value
            .split('')
            .map((char, index) => (positions.includes(index) ? maskChar : char))
            .join('');
    }

    // Calculate the range to mask
    const startIndex = Math.max(0, Math.min(showStart, value.length));
    const endIndex = Math.max(0, Math.min(showEnd, value.length - startIndex));
    const maskLength = Math.max(0, value.length - startIndex - endIndex);

    // Build the masked string
    const start = value.substring(0, startIndex);
    const masked = maskChar.repeat(maskLength);
    const end = value.substring(value.length - endIndex);

    return start + masked + end;
};
