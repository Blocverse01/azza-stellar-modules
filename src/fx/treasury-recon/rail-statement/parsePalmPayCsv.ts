import { Data } from 'effect';

export const PALMPAY_CSV_MAX_ROWS = 20_000;

export class PalmPayStatementError extends Data.TaggedError('PalmPayStatementError')<{
    readonly message: string;
    readonly code: string;
}> {}

/** Normalized header → canonical field. Keys are lowercase with spaces/_/- stripped. */
export const PALMPAY_CSV_HEADER_ALIASES = {
    orderId: [
        'orderid',
        'merchantorderid',
        'merchantorder',
        'merchantreference',
        'reference',
        'paymentreference',
        'merchantorderno',
    ],
    orderNo: [
        'orderno',
        'palmpayorderno',
        'palmpayorderid',
        'palmpayordernumber',
        'transactionid',
        'txnid',
        'transactionno',
    ],
    sessionId: ['sessionid', 'session', 'nibsssessionid', 'nibsbsessionid'],
    amount: ['amountngn', 'amount', 'transactionamount', 'payoutamount', 'orderamount'],
    amountKobo: ['amountkobo', 'amountinkobo'],
    status: ['orderstatus', 'status', 'transactionstatus', 'payoutstatus'],
    createdTime: [
        'createdtime',
        'createtime',
        'createdat',
        'createddate',
        'transactiondate',
        'transactiontime',
        'date',
        'datetime',
    ],
    completedTime: ['completedtime', 'completetime', 'completedat', 'finishtime', 'updatedtime'],
    fee: ['fee', 'feeamount', 'charges', 'feengn'],
    feeKobo: ['feekobo', 'feeinkobo'],
    payeeName: [
        'payeename',
        'beneficiaryname',
        'accountname',
        'creditaccountname',
        'recipientname',
    ],
    payeeAccountNumber: [
        'payeebankaccno',
        'payeeaccountnumber',
        'payeeaccountno',
        'accountnumber',
        'creditaccountnumber',
        'beneficiaryaccount',
        'beneficiaryaccountnumber',
    ],
    payeeBankCode: [
        'payeebankcode',
        'bankcode',
        'destinationinstitutioncode',
        'bank',
        'destinationbankcode',
    ],
    remark: ['remark', 'narration', 'message', 'description', 'note'],
    currency: ['currency', 'currencycode', 'ccy'],
    transferType: ['transfertype', 'type', 'transactiontype'],
    isReversed: ['isreversed', 'reversed', 'reversal', 'isreversal'],
} as const;

export type PalmPayCsvCanonicalField = keyof typeof PALMPAY_CSV_HEADER_ALIASES;

export const PALMPAY_CSV_IDENTITY_FIELDS: readonly PalmPayCsvCanonicalField[] = [
    'orderId',
    'orderNo',
    'sessionId',
];

export interface PalmPayCsvParseResult {
    headers: string[];
    rows: Record<string, string>[];
    recognizedFields: PalmPayCsvCanonicalField[];
}

const IDENTITY_ALIASES = new Set<string>(
    PALMPAY_CSV_IDENTITY_FIELDS.flatMap((field) => [...PALMPAY_CSV_HEADER_ALIASES[field]])
);

export function normalizePalmPayCsvHeader(header: string): string {
    return header
        .replace(/^\uFEFF/, '')
        .trim()
        .toLowerCase()
        .replace(/[\s_\-/().]+/g, '');
}

export function detectPalmPayCsvDelimiter(headerLine: string): ',' | ';' {
    let commas = 0;
    let semicolons = 0;
    let inQuotes = false;
    for (let i = 0; i < headerLine.length; i += 1) {
        const ch = headerLine[i];
        if (ch === '"') {
            if (inQuotes && headerLine[i + 1] === '"') {
                i += 1;
                continue;
            }
            inQuotes = !inQuotes;
            continue;
        }
        if (inQuotes) continue;
        if (ch === ',') commas += 1;
        if (ch === ';') semicolons += 1;
    }
    return semicolons > commas ? ';' : ',';
}

export function parseCsvRecords(text: string): string[][] {
    const input = text.replace(/^\uFEFF/, '');
    const firstLineEnd = input.search(/\r\n|\n|\r/);
    const headerLine = firstLineEnd === -1 ? input : input.slice(0, firstLineEnd);
    const delimiter = detectPalmPayCsvDelimiter(headerLine);

    const rows: string[][] = [];
    let field = '';
    let row: string[] = [];
    let inQuotes = false;

    for (let i = 0; i < input.length; i += 1) {
        const ch = input[i];
        if (inQuotes) {
            if (ch === '"') {
                if (input[i + 1] === '"') {
                    field += '"';
                    i += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                field += ch;
            }
            continue;
        }

        if (ch === '"') {
            inQuotes = true;
            continue;
        }
        if (ch === delimiter) {
            row.push(field);
            field = '';
            continue;
        }
        if (ch === '\n') {
            row.push(field);
            rows.push(row);
            field = '';
            row = [];
            continue;
        }
        if (ch === '\r') {
            if (input[i + 1] === '\n') continue;
            row.push(field);
            rows.push(row);
            field = '';
            row = [];
            continue;
        }
        field += ch;
    }

    if (inQuotes) {
        throw new PalmPayStatementError({
            message: 'CSV has an unclosed quoted field',
            code: 'CSV_PARSE_FAILED',
        });
    }

    if (field.length > 0 || row.length > 0) {
        row.push(field);
        rows.push(row);
    }

    return rows.filter((cells) => cells.some((cell) => cell.trim().length > 0));
}

export function parsePalmPayCsv(text: string): PalmPayCsvParseResult {
    const trimmed = text.replace(/^\uFEFF/, '').trim();
    if (!trimmed) {
        throw new PalmPayStatementError({
            message: 'CSV text is empty',
            code: 'CSV_EMPTY',
        });
    }

    const records = parseCsvRecords(trimmed);
    const headerRow = records[0];
    if (!headerRow || headerRow.every((cell) => cell.trim() === '')) {
        throw new PalmPayStatementError({
            message: 'CSV is missing a header row',
            code: 'CSV_PARSE_FAILED',
        });
    }

    const headers = headerRow.map((header) => header.replace(/^\uFEFF/, '').trim());
    const recognizedFields = Object.entries(PALMPAY_CSV_HEADER_ALIASES)
        .filter(([, aliases]) =>
            headers.some((header) =>
                (aliases as readonly string[]).includes(normalizePalmPayCsvHeader(header))
            )
        )
        .map(([field]) => field as PalmPayCsvCanonicalField);

    const hasIdentity = headers.some((header) =>
        IDENTITY_ALIASES.has(normalizePalmPayCsvHeader(header))
    );
    if (!hasIdentity) {
        throw new PalmPayStatementError({
            message:
                'CSV headers must include an identity column (orderId / orderNo / sessionId / reference)',
            code: 'CSV_HEADERS_UNRECOGNIZED',
        });
    }

    const dataRows = records.slice(1);
    if (dataRows.length > PALMPAY_CSV_MAX_ROWS) {
        throw new PalmPayStatementError({
            message: `CSV exceeds ${PALMPAY_CSV_MAX_ROWS} data rows`,
            code: 'CSV_TOO_LARGE',
        });
    }

    const rows = dataRows.map((cells) => {
        const row: Record<string, string> = {};
        headers.forEach((header, index) => {
            row[header] = cells[index] ?? '';
        });
        return row;
    });

    return { headers, rows, recognizedFields };
}
