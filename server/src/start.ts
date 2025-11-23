import app from "./app";
import { prisma } from "./lib/prisma";
import { env } from "./config/env";
import { startSchedulers } from "./schedulers";

const PORT = Number(process.env.PORT ?? 4000);

async function main() {
  try {
    await prisma.$connect();

    app.listen(PORT, () => {
      // simple banner
      // eslint-disable-next-line no-console
      console.log(
        [
          "",
          "============================================================",
          `🚀 API listening on :${PORT} (chain ${env.CHAIN_ID})`,
          `🌐 RPC: ${process.env.RPC_URL_ARBITRUM || "(unset)"}`,
          "============================================================",
          "",
        ].join("\n")
      );

      // kick off periodic freshness & telemetry workers
      startSchedulers();
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("Fatal during startup:", err);
    process.exit(1);
  }
}

function onShutdown(sig: string) {
  // eslint-disable-next-line no-console
  console.warn(`Shutting down (${sig})…`);
  Promise.resolve()
    .then(() => prisma.$disconnect().catch(() => {}))
    .then(() => process.exit(0));
}

process.on("SIGINT", () => onShutdown("SIGINT"));
process.on("SIGTERM", () => onShutdown("SIGTERM"));
process.on("uncaughtException", (err) => {
  // eslint-disable-next-line no-console
  console.error("uncaughtException", err);
});
process.on("unhandledRejection", (reason) => {
  // eslint-disable-next-line no-console
  console.error("unhandledRejection", reason);
});

main();
