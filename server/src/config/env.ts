import "dotenv/config";

/** helpers */
function req(key: string): string {
  const v = process.env[key];
  if (!v || v.trim() === "") throw new Error(`Missing required env: ${key}`);
  return v.trim();
}
function any(keys: string[], opts: { required?: boolean; def?: string } = {}): string {
  for (const k of keys) {
    const v = process.env[k];
    if (v && v.trim() !== "") return v.trim();
  }
  if (opts.def !== undefined) return opts.def;
  if (opts.required) throw new Error(`Missing required env: ${keys.join(" or ")}`);
  return "";
}
function csv(key: string): string[] {
  const v = process.env[key];
  if (!v) return [];
  return v.split(",").map((x) => x.trim()).filter(Boolean);
}

// quiet mode
const QUIET =
  String(process.env.QUIET ?? "").toLowerCase() === "true" ||
  String(process.env.LOG_LEVEL ?? "").toLowerCase() === "silent";

const warn = (...args: any[]) => {
  if (!QUIET) console.warn(...args);
};

function parseChainlinkFeeds(): Record<string, string> {
  const b64 = process.env.CHAINLINK_FEEDS_JSON_B64;
  if (b64) {
    try {
      const raw = Buffer.from(b64, "base64").toString("utf8");
      return JSON.parse(raw);
    } catch (e) {
      warn("[env] Failed to parse CHAINLINK_FEEDS_JSON_B64:", (e as Error).message);
    }
  }
  const raw = process.env.CHAINLINK_FEEDS_JSON ?? "{}";
  try {
    return JSON.parse(raw);
  } catch {
    // try to clean comments/trailing commas
    const cleaned = raw
      .split("\n")
      .map((line) => line.replace(/^\s*(\/\/|#).*$/g, ""))
      .join("\n")
      .replace(/,\s*([}\]])/g, "$1");
    try {
      return JSON.parse(cleaned);
    } catch (e2) {
      warn("[env] Failed to parse CHAINLINK_FEEDS_JSON:", (e2 as Error).message);
      return {};
    }
  }
}

const ARBITRUM = 42161;
const CHAIN_ID = Number(process.env.CHAIN_ID ?? ARBITRUM);

/** known defaults for Arbitrum One */
const ARB_DEFAULTS = {
  UNIV3_FACTORY: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
  UNIV3_QUOTER: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e", // QuoterV2
  CAMELOT_V2_FACTORY: "0x6EcCab422D763aC031210895C81787E87B43A652",
  CAMELOT_V2_ROUTER: "0xc873fEcbd354f5A56E00E710B90EF4201db2448d",
} as const;

/** core required */
const DATABASE_URL = req("DATABASE_URL");
const RPC_URL_ARBITRUM = req("RPC_URL_ARBITRUM");
const PRIVATE_KEY = req("PRIVATE_KEY");

/** tokens */
const WETH = req("WETH");
const USDC = req("USDC");
const USDCe = process.env.USDCe?.trim() ?? "";
const USDT = process.env.USDT?.trim() ?? "";

/** routers/factories (accept multiple naming styles; default to known Arbitrum addresses) */
let UNIV3_QUOTER = any(["UNIV3_QUOTER", "UNISWAP_V3_QUOTER"], {
  def: CHAIN_ID === ARBITRUM ? ARB_DEFAULTS.UNIV3_QUOTER : undefined,
});
let UNIV3_FACTORY = any(["UNIV3_FACTORY", "UNISWAP_V3_FACTORY"], {
  def: CHAIN_ID === ARBITRUM ? ARB_DEFAULTS.UNIV3_FACTORY : undefined,
});
let CAMELOT_V2_ROUTER = any(["CAMELOT_V2_ROUTER", "CAMELOT_ROUTER", "CAMELOT_ROUTER_V2"], {
  def: CHAIN_ID === ARBITRUM ? ARB_DEFAULTS.CAMELOT_V2_ROUTER : undefined,
});
let CAMELOT_V2_FACTORY = any(["CAMELOT_V2_FACTORY", "CAMELOT_FACTORY", "CAMELOT_FACTORY_V2"], {
  def: CHAIN_ID === ARBITRUM ? ARB_DEFAULTS.CAMELOT_V2_FACTORY : undefined,
});

/** detect a common mistake: router var holding the factory address */
if (
  CHAIN_ID === ARBITRUM &&
  CAMELOT_V2_ROUTER.toLowerCase() === ARB_DEFAULTS.CAMELOT_V2_FACTORY.toLowerCase()
) {
  warn(
    "[env] Detected CAMELOT_V2_ROUTER equals factory; defaulting router to",
    ARB_DEFAULTS.CAMELOT_V2_ROUTER
  );
  CAMELOT_V2_FACTORY = CAMELOT_V2_ROUTER;
  CAMELOT_V2_ROUTER = ARB_DEFAULTS.CAMELOT_V2_ROUTER;
}

/** lending infra (required) */
const AAVE_V3_POOL = req("AAVE_V3_POOL");
const BALANCER_VAULT = req("BALANCER_VAULT");

/** optional deployed executor */
const FLASH_ARBITRUM = process.env.FLASH_ARBITRUM?.trim() ?? "";

/** token intelligence seeds & hygiene */
const AAVE_RESERVES = csv("AAVE_RESERVES_CSV");
const BALANCER_TOKENS = csv("BALANCER_TOKENS_CSV");
const DEX_HOT_TOKENS = csv("DEX_HOT_TOKENS_CSV");

const CHAINLINK_FEEDS = parseChainlinkFeeds();

const MIN_LIQ_USD = Number(process.env.MIN_LIQ_USD ?? "10000");
const MIN_POOL_AGE_DAYS = Number(process.env.MIN_POOL_AGE_DAYS ?? "3");
const MIN_OBS_CARDINALITY = Number(process.env.MIN_OBS_CARDINALITY ?? "64");

const FEE_TIERS = (process.env.FEE_TIERS_CSV ?? "100,500,3000,10000")
  .split(",")
  .map((x) => Number(x.trim()))
  .filter((x) => !Number.isNaN(x));

const QUOTE_AMOUNT_ETH_WEI = BigInt(process.env.QUOTE_AMOUNT_ETH_WEI ?? "10000000000000000"); // 0.01 ETH

// Keep default at 30s; scanner will hard-clamp ≤30s anyway.
const PRICE_FRESHNESS_SEC = Number(process.env.PRICE_FRESHNESS_SEC ?? "30");

/** scanner/executor misc */
const SCAN_INTERVAL_MS = Number(process.env.SCAN_INTERVAL_MS ?? "10000");
const ALLOWED_RISKS_CSV = process.env.ALLOWED_RISKS_CSV ?? "LOW,MEDIUM";
const MIN_PROFIT_USD = Number(process.env.MIN_PROFIT_USD ?? "1");
const SWEEP_THRESHOLD_USD = Number(process.env.SWEEP_THRESHOLD_USD ?? "20");

const L1_FEE_BUFFER_WEI = BigInt(process.env.L1_FEE_BUFFER_WEI ?? "0");

// new reads
const MAX_GAS_GWEI = Number(process.env.MAX_GAS_GWEI ?? "0");
const PRIVATE_TX = String(process.env.PRIVATE_TX ?? "").toLowerCase() === "true";
const RPC_URL_PRIVATE = process.env.RPC_URL_PRIVATE?.trim() ?? "";

export const env = {
  VIEWER_TOKEN: String(process.env.VIEWER_TOKEN || ""),
  OPERATOR_TOKEN: String(process.env.OPERATOR_TOKEN || ""),
  ADMIN_TOKEN: String(process.env.ADMIN_TOKEN || ""),
  RPC_URL_FALLBACK: String(process.env.RPC_URL_FALLBACK || ""),
  REDIS_URL: String(process.env.REDIS_URL || ""),
  NODE_ENV: process.env.NODE_ENV ?? "development",
  CORS_ORIGIN: process.env.CORS_ORIGIN ?? "*",
  QUIET,

  // chain/runtime
  CHAIN_ID,
  DATABASE_URL,
  RPC_URL_ARBITRUM,
  PRIVATE_KEY,

  // tokens
  WETH,
  USDC,
  USDCe,
  USDT,

  // routers/factories
  UNIV3_QUOTER,
  UNIV3_FACTORY,
  CAMELOT_V2_ROUTER,
  CAMELOT_V2_FACTORY,

  // lending infra
  AAVE_V3_POOL,
  BALANCER_VAULT,

  // executor
  FLASH_ARBITRUM,

  // seeds & hygiene
  AAVE_RESERVES,
  BALANCER_TOKENS,
  DEX_HOT_TOKENS,
  CHAINLINK_FEEDS,
  MIN_LIQ_USD,
  MIN_POOL_AGE_DAYS,
  MIN_OBS_CARDINALITY,
  FEE_TIERS,
  QUOTE_AMOUNT_ETH_WEI,
  PRICE_FRESHNESS_SEC,

  // scanner/executor
  SCAN_INTERVAL_MS,
  ALLOWED_RISKS_CSV,
  MIN_PROFIT_USD,
  SWEEP_THRESHOLD_USD,

  // fees
  L1_FEE_BUFFER_WEI,

  // gas/lane
  MAX_GAS_GWEI,
  PRIVATE_TX,
  RPC_URL_PRIVATE,
};
