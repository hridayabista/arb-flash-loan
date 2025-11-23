import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { ethers } from "ethers";
import { provider } from "../lib/ethers";
const ERC20 = new ethers.Interface(["function allowance(address owner, address spender) view returns (uint256)"]);
export async function checkAndRecordAllowances(owner: string, spenders: string[]) {
  const tokens = await prisma.token.findMany({ where: { chainId: env.CHAIN_ID, enabled: true } });
  for (const t of tokens) {
    for (const sp of spenders) {
      try {
        const data = ERC20.encodeFunctionData("allowance", [ owner, sp ]);
        const out = await (provider as any).call({ to: t.address, data });
        const [allow] = ERC20.decodeFunctionResult("allowance", out);
        await prisma.allowance.create({ data: { chainId: env.CHAIN_ID, owner, token: t.address, spender: sp, allowance: BigInt(allow) } });
      } catch {}
    }
  }
}
