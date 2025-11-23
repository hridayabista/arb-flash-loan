import { ethers, JsonRpcProvider } from "ethers";
import { env } from "../config/env";
export function makeProvider(url: string) { return new JsonRpcProvider(url, env.CHAIN_ID); }
export const provider = new JsonRpcProvider(env.RPC_URL_ARBITRUM, env.CHAIN_ID);
export const wallet = new ethers.Wallet(env.PRIVATE_KEY, provider);
export const providerFallback = env.RPC_URL_FALLBACK ? makeProvider(env.RPC_URL_FALLBACK) : null as any;
export async function withFailover<T>(fn: (p: JsonRpcProvider)=>Promise<T>): Promise<T> {
  try { return await fn(provider); } catch (e) { if (providerFallback) return await fn(providerFallback); throw e; }
}
