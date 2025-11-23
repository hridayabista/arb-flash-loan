// server/src/services/policy.service.ts
import { prisma } from "../lib/prisma";
import { env } from "../config/env";

type Risk = "LOW" | "MEDIUM" | "HIGH";

type GasCaps = Partial<Record<Risk, number>>; // gwei per bucket

type Extras = {
    gasCaps?: GasCaps;                   // { LOW: 40, MEDIUM: 60, HIGH: 80 }
    maxConcurrent?: number;              // default 1
    dailyProfitTargetUsd?: number;       // if reached, halt auto-exec
    haltOnDrawdownUsd?: number;          // if daily pnl <= -X, halt auto-exec
    treasuryAddress?: string;            // destination wallet for sweeps
};

function parseCsv(csv: string | null | undefined): Set<Risk> {
    if (!csv) return new Set();
    const s = csv
        .split(",")
        .map((x) => x.trim().toUpperCase())
        .filter((x) => x === "LOW" || x === "MEDIUM" || x === "HIGH") as Risk[];
    return new Set(s);
}

function getExtras(setting: any | null): Extras {
    const e = (setting?.extras ?? {}) as Extras;
    return {
        gasCaps: e.gasCaps ?? {},
        maxConcurrent: typeof e.maxConcurrent === "number" ? e.maxConcurrent : 1,
        dailyProfitTargetUsd: typeof e.dailyProfitTargetUsd === "number" ? e.dailyProfitTargetUsd : undefined,
        haltOnDrawdownUsd: typeof e.haltOnDrawdownUsd === "number" ? e.haltOnDrawdownUsd : undefined,
        treasuryAddress: typeof e.treasuryAddress === "string" ? e.treasuryAddress : undefined,
    };
}

export async function getPolicySnapshot() {
    const setting = await prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } });
    const extras = getExtras(setting);
    const allowedGlobal = parseCsv(setting?.allowedRisksCsv ?? "LOW,MEDIUM");
    return {
        chainId: env.CHAIN_ID,
        allowedRisks: [...allowedGlobal],
        minProfitUsd: setting?.minProfitUsd != null ? Number(setting.minProfitUsd) : env.MIN_PROFIT_USD,
        sweepThresholdUsd:
            setting?.sweepThresholdUsd != null ? Number(setting.sweepThresholdUsd) : env.SWEEP_THRESHOLD_USD,
        gasCaps: extras.gasCaps ?? {},
        maxConcurrent: extras.maxConcurrent ?? 1,
        dailyProfitTargetUsd: extras.dailyProfitTargetUsd ?? null,
        haltOnDrawdownUsd: extras.haltOnDrawdownUsd ?? null,
        treasuryAddress: extras.treasuryAddress ?? null,
        raw: setting,
    };
}

/** Update policy knobs (writes into Setting & Setting.extras) */
export async function patchPolicy(patch: Partial<{
    allowedRisksCsv: string;
    minProfitUsd: number;
    sweepThresholdUsd: number;
    gasCaps: GasCaps;
    maxConcurrent: number;
    dailyProfitTargetUsd: number | null;
    haltOnDrawdownUsd: number | null;
    treasuryAddress: string | null;
}>) {
    const current = await prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } });
    const extras = getExtras(current);

    const newExtras: Extras = {
        ...extras,
        gasCaps: patch.gasCaps ? { ...(extras.gasCaps ?? {}), ...patch.gasCaps } : extras.gasCaps,
        maxConcurrent:
            typeof patch.maxConcurrent === "number" ? patch.maxConcurrent : extras.maxConcurrent,
        dailyProfitTargetUsd:
            typeof patch.dailyProfitTargetUsd === "number" || patch.dailyProfitTargetUsd === null
                ? (patch.dailyProfitTargetUsd as any)
                : extras.dailyProfitTargetUsd,
        haltOnDrawdownUsd:
            typeof patch.haltOnDrawdownUsd === "number" || patch.haltOnDrawdownUsd === null
                ? (patch.haltOnDrawdownUsd as any)
                : extras.haltOnDrawdownUsd,
        treasuryAddress:
            typeof patch.treasuryAddress === "string" || patch.treasuryAddress === null
                ? (patch.treasuryAddress as any)
                : extras.treasuryAddress,
    };

    const updated = await prisma.setting.upsert({
        where: { id: current?.id ?? "" },
        create: {
            chainId: env.CHAIN_ID,
            allowedRisksCsv: patch.allowedRisksCsv ?? "LOW,MEDIUM",
            minProfitUsd: (patch.minProfitUsd ?? env.MIN_PROFIT_USD) as any,
            sweepThresholdUsd: (patch.sweepThresholdUsd ?? env.SWEEP_THRESHOLD_USD) as any,
            extras: newExtras as any,
        },
        update: {
            allowedRisksCsv: patch.allowedRisksCsv ?? current?.allowedRisksCsv ?? "LOW,MEDIUM",
            minProfitUsd:
                (typeof patch.minProfitUsd === "number" ? patch.minProfitUsd : current?.minProfitUsd) as any,
            sweepThresholdUsd:
                (typeof patch.sweepThresholdUsd === "number"
                    ? patch.sweepThresholdUsd
                    : current?.sweepThresholdUsd) as any,
            extras: newExtras as any,
        },
    });

    return getPolicySnapshot();
}

function tokenAllowedRisks(token: any): Set<Risk> | null {
    const csv = (token as any)?.allowedRisksCsvOverride as string | undefined;
    if (!csv) return null;
    const parsed = parseCsv(csv);
    return parsed.size ? parsed : null;
}

export function effectiveAllowed(
    globalAllowed: Set<Risk>,
    token: any
): Set<Risk> {
    const per = tokenAllowedRisks(token);
    if (!per) return globalAllowed;
    // intersection
    return new Set([...globalAllowed].filter((x) => per.has(x)));
}

export function effectiveMinProfitUsd(globalMin: number, token: any): number {
    const v = (token as any)?.minProfitUsdOverride;
    return typeof v === "number" ? v : globalMin;
}

/** concurrency check using Execution rows */
export async function checkConcurrency(maxConcurrent: number) {
    const active = await prisma.execution.count({
        where: {
            status: { in: ["PENDING", "SIMULATING", "SENT"] as any },
        },
    });
    return { ok: active < maxConcurrent, active, maxConcurrent };
}

/** sum pnlUsd for executions since UTC midnight */
export async function getTodayPnlUsd() {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    const rows = await prisma.execution.findMany({
        where: { finishedAt: { gte: start }, pnlUsd: { not: null } },
        select: { pnlUsd: true },
    });
    return rows.reduce((acc, r) => acc + Number(r.pnlUsd ?? 0), 0);
}

export async function checkDailyTargets(extras: Extras) {
    const today = await getTodayPnlUsd();
    if (typeof extras.dailyProfitTargetUsd === "number" && today >= extras.dailyProfitTargetUsd) {
        return { ok: false, reason: `dailyProfitTargetReached(${today.toFixed(2)} ≥ ${extras.dailyProfitTargetUsd})` };
    }
    if (typeof extras.haltOnDrawdownUsd === "number" && today <= -(extras.haltOnDrawdownUsd)) {
        return { ok: false, reason: `dailyDrawdown(${today.toFixed(2)} ≤ -${extras.haltOnDrawdownUsd})` };
    }
    return { ok: true, reason: null as string | null };
}

/** profit routing policy: ≥ sweepThresholdUsd => sweep to ETH/treasury else keep */
export function profitRoutingDecision(params: {
    netProfitUsd: number;
    sweepThresholdUsd: number;
    treasuryAddress?: string | null;
}) {
    const { netProfitUsd, sweepThresholdUsd, treasuryAddress } = params;
    if (netProfitUsd >= sweepThresholdUsd) {
        return {
            action: "SWEEP" as const,
            to: treasuryAddress ?? null,
            tokenOut: "ETH",
            note: `profit ≥ ${sweepThresholdUsd}, sweep to ETH${treasuryAddress ? ` → ${treasuryAddress}` : ""}`,
        };
    }
    return {
        action: "KEEP" as const,
        to: null,
        tokenOut: "BASE",
        note: `profit < ${sweepThresholdUsd}, keep base token`,
    };
}

/** Normalize a machine-readable code alongside the human message. */
function withReason(code: string, message: string | null) {
    return { reasonCode: code, reason: message };
}

export async function evaluatePolicy(params: {
    tokenA: any;                    // Token row (includes overrides)
    riskLevel: Risk;
    netProfitUsd: number;
}) {
    const setting = await prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } });
    const extras = getExtras(setting);
    const globalAllowed = parseCsv(setting?.allowedRisksCsv ?? "LOW,MEDIUM");
    const allowed = effectiveAllowed(globalAllowed, params.tokenA);
    const minProfitUsdEff = effectiveMinProfitUsd(
        setting?.minProfitUsd != null ? Number(setting.minProfitUsd) : env.MIN_PROFIT_USD,
        params.tokenA
    );
    // risk bucket allow?
    if (!allowed.has(params.riskLevel)) {
        return {
            eligible: false,
            ...withReason("riskNotAllowed", `riskNotAllowed(${params.riskLevel})`),
            minProfitUsd: minProfitUsdEff,
            gasCapGwei: (extras.gasCaps?.[params.riskLevel] ?? (setting?.maxGasGwei ?? 0)) || 0,
            profitRouting: profitRoutingDecision({
                netProfitUsd: params.netProfitUsd,
                sweepThresholdUsd:
                    setting?.sweepThresholdUsd != null ? Number(setting.sweepThresholdUsd) : env.SWEEP_THRESHOLD_USD,
                treasuryAddress: extras.treasuryAddress,
            }),
            autoExecEligible: (params.tokenA as any)?.autoExecEligible !== false,
        };
    }
    // min profit?
    if (params.netProfitUsd < minProfitUsdEff) {
        return {
            eligible: false,
            ...withReason("belowMinProfit", `belowMinProfit(${params.netProfitUsd.toFixed(4)} < ${minProfitUsdEff})`),
            minProfitUsd: minProfitUsdEff,
            gasCapGwei: (extras.gasCaps?.[params.riskLevel] ?? (setting?.maxGasGwei ?? 0)) || 0,
            profitRouting: profitRoutingDecision({
                netProfitUsd: params.netProfitUsd,
                sweepThresholdUsd:
                    setting?.sweepThresholdUsd != null ? Number(setting.sweepThresholdUsd) : env.SWEEP_THRESHOLD_USD,
                treasuryAddress: extras.treasuryAddress,
            }),
            autoExecEligible: (params.tokenA as any)?.autoExecEligible !== false,
        };
    }
    // concurrency / daily targets
    const conc = await checkConcurrency(extras.maxConcurrent ?? 1);
    if (!conc.ok) {
        return {
            eligible: false,
            ...withReason("concurrency", `concurrency(${conc.active}/${conc.maxConcurrent})`),
            minProfitUsd: minProfitUsdEff,
            gasCapGwei: (extras.gasCaps?.[params.riskLevel] ?? (setting?.maxGasGwei ?? 0)) || 0,
            profitRouting: profitRoutingDecision({
                netProfitUsd: params.netProfitUsd,
                sweepThresholdUsd:
                    setting?.sweepThresholdUsd != null ? Number(setting.sweepThresholdUsd) : env.SWEEP_THRESHOLD_USD,
                treasuryAddress: extras.treasuryAddress,
            }),
            autoExecEligible: (params.tokenA as any)?.autoExecEligible !== false,
        };
    }
    const daily = await checkDailyTargets(extras);
    if (!daily.ok) {
        const reasonMsg = daily.reason ?? "dailyPolicy";
        const code = reasonMsg.startsWith("dailyProfitTargetReached")
            ? "dailyProfitTarget"
            : reasonMsg.startsWith("dailyDrawdown")
                ? "dailyDrawdown"
                : "dailyPolicy";
        return {
            eligible: false,
            ...withReason(code, reasonMsg),
            minProfitUsd: minProfitUsdEff,
            gasCapGwei: (extras.gasCaps?.[params.riskLevel] ?? (setting?.maxGasGwei ?? 0)) || 0,
            profitRouting: profitRoutingDecision({
                netProfitUsd: params.netProfitUsd,
                sweepThresholdUsd:
                    setting?.sweepThresholdUsd != null ? Number(setting.sweepThresholdUsd) : env.SWEEP_THRESHOLD_USD,
                treasuryAddress: extras.treasuryAddress,
            }),
            autoExecEligible: (params.tokenA as any)?.autoExecEligible !== false,
        };
    }

    // all clear
    return {
        eligible: true,
        ...withReason("eligible", null),
        minProfitUsd: minProfitUsdEff,
        gasCapGwei: (extras.gasCaps?.[params.riskLevel] ?? (setting?.maxGasGwei ?? 0)) || 0,
        profitRouting: profitRoutingDecision({
            netProfitUsd: params.netProfitUsd,
            sweepThresholdUsd:
                setting?.sweepThresholdUsd != null ? Number(setting.sweepThresholdUsd) : env.SWEEP_THRESHOLD_USD,
            treasuryAddress: extras.treasuryAddress,
        }),
        autoExecEligible: (params.tokenA as any)?.autoExecEligible !== false,
    };
}
