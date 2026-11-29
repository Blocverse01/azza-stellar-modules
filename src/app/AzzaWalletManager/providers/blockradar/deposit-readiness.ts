import type { BlockradarAddress } from '@/app/Blockradar/schema';
import type { AllSupportedBlockchains } from '@/resources/web3/core/blockchains';

// A Stellar address is only safe to show for deposits once Blockradar has activated
// it (funded reserve + USDC/EURC trustlines); depositing to an unactivated address is
// rejected on-chain and funds can be lost. Absent Stellar config counts as not-ready
// (fail-safe). Every other network is always deposit-ready.
export const computeDepositReady = (
    network: AllSupportedBlockchains,
    configurations: BlockradarAddress['configurations']
): boolean => network !== 'Stellar' || configurations.stellar?.activated === true;
