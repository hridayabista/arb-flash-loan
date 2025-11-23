-- CreateTable
CREATE TABLE "PoolStat" (
    "id" TEXT NOT NULL,
    "chainId" INTEGER NOT NULL,
    "pool" TEXT NOT NULL,
    "token0" TEXT NOT NULL,
    "token1" TEXT NOT NULL,
    "feeTier" INTEGER,
    "dex" TEXT NOT NULL,
    "blockNumber" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liquidity" DECIMAL(65,30) NOT NULL,
    "sqrtPriceX96" TEXT NOT NULL,
    "tvlUsd" DECIMAL(65,30),

    CONSTRAINT "PoolStat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PoolStat_chainId_pool_blockNumber_idx" ON "PoolStat"("chainId", "pool", "blockNumber");
