import { provider } from "./ethers";

/** Simple Arbitrum gas oracle wrapper */
export async function getGasSnapshot() {
    const fee = await provider.getFeeData().catch(() => null as any);
    const gasPriceWei = fee?.gasPrice ?? 0n; // Arbitrum uses legacy-style mostly
    const maxFeePerGas = fee?.maxFeePerGas ?? 0n;
    const maxPriorityFeePerGas = fee?.maxPriorityFeePerGas ?? 0n;
    return { gasPriceWei, maxFeePerGas, maxPriorityFeePerGas };
}

/** Rough tx cost estimation: gas * gasPrice + optional L1 data fee buffer */
export function estimateTxCostWei(gasLimit: bigint, gasPriceWei: bigint, l1DataFeeWei: bigint = 0n) {
    return gasLimit * gasPriceWei + l1DataFeeWei;
}
