export type BlockradarWalletRole = 'master-wallet' | 'onramp-payout' | 'offramp-hot-wallet';

export interface BlockradarScanTarget {
    chain: string;
    walletId: string;
    addressId: string | null;
    role: BlockradarWalletRole;
}

export interface BlockradarListedWallet {
    id: string;
    address?: string;
    name?: string;
    network?: string;
    status?: string;
    blockchainName?: string;
    blockchainSlug?: string;
    [key: string]: unknown;
}

export interface BlockradarTransactionListItem {
    id?: string;
    reference?: string | null;
    hash?: string | null;
    type?: string;
    status?: string;
    amount?: string | number;
    fee?: string | number | null;
    gasFee?: string | number | null;
    currency?: string | null;
    senderAddress?: string | null;
    recipientAddress?: string | null;
    note?: string | null;
    confirmed?: boolean;
    createdAt?: string;
    updatedAt?: string;
    asset?: {
        symbol?: string;
        [key: string]: unknown;
    } | null;
    address?: {
        id?: string;
        address?: string;
        [key: string]: unknown;
    } | null;
    [key: string]: unknown;
}

export interface BlockradarListQuery {
    page?: number;
    pageSize?: number;
}

export interface BlockradarPagination {
    page: number;
    pageSize: number;
    total?: number;
    totalPages?: number;
}

export interface BlockradarPagedResult<T> {
    items: T[];
    pagination: BlockradarPagination;
    raw: unknown;
}

export interface BlockradarCollectedPages<T> {
    items: T[];
    pages: Array<BlockradarPagedResult<T>>;
}
