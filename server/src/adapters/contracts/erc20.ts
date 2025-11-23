import { ethers, type InterfaceAbi } from "ethers";
import { provider } from "../../lib/ethers";
import erc20Artifact from "../../../abi/ERC20.json";

// cast JSON properly so TS knows it has .abi
const erc20Abi = (erc20Artifact as { abi: InterfaceAbi }).abi;

function erc20(address: string) {
    return new ethers.Contract(address, erc20Abi, provider);
}

export async function readErc20Meta(address: string) {
    const c = erc20(address);
    const [name, symbol, decimals] = await Promise.all([
        c.name().catch(() => ""),
        c.symbol().catch(() => ""),
        c.decimals().catch(() => 18),
    ]);
    return { name, symbol, decimals: Number(decimals) };
}

export async function readErc20Balance(address: string, wallet: string) {
    const c = erc20(address);
    const [decimals, raw] = await Promise.all([
        c.decimals().catch(() => 18),
        c.balanceOf(wallet).catch(() => 0n),
    ]);
    return { raw: BigInt(raw), decimals: Number(decimals) };
}
