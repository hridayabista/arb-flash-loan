import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { ethers } from "ethers";
import { provider } from "../lib/ethers";

const FLASH_ABI = [
  "event Executed(bytes32 indexed tag,address indexed base,uint256 routeOut,uint256 repay,uint256 profit,int256 profitUsd)"
];

const iface = new ethers.Interface(FLASH_ABI);
// Event signature (no indexed annotations in the signature string)
const EXEC_SIG = "Executed(bytes32,address,uint256,uint256,uint256,int256)";

/** Resolve the Executed() topic in a null-safe way. */
function getExecutedTopic(): string {
  try {
    // In ethers v6, getEvent throws if not found; topicHash may still be undefined in some builds
    const ev = iface.getEvent("Executed") as any;
    const topic = ev?.topicHash as string | undefined;
    if (topic && typeof topic === "string") return topic;
  } catch {
    // fallthrough to computed signature hash
  }
  // Fallback: keccak256 of the canonical signature
  return ethers.id(EXEC_SIG);
}

export async function runReconcileOnce() {
  const set = await prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } });
  const toBlock = await provider.getBlockNumber();
  const fromBlock = Number((set as any)?.lastReconcileFromBlock ?? (toBlock - 5000));
  const addr = env.FLASH_ARBITRUM;
  if (!addr) return;

  const executedTopic = getExecutedTopic();

  const logs = await provider
    .getLogs({
      address: addr,
      fromBlock,
      toBlock,
      topics: [executedTopic],
    })
    .catch(() => [] as any[]);

  // (You can parse logs here if desired using iface.parseLog)

  await prisma.setting.updateMany({
    where: { chainId: env.CHAIN_ID },
    data: { lastReconcileFromBlock: toBlock } as any,
  });
}
