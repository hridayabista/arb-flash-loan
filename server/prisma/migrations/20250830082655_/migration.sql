-- CreateTable
CREATE TABLE "Opportunity" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "network" TEXT NOT NULL,
    "tokenA" TEXT NOT NULL,
    "tokenB" TEXT NOT NULL,
    "feeAB" INTEGER NOT NULL,
    "feeBA" INTEGER NOT NULL,
    "useV2Second" BOOLEAN NOT NULL,
    "amountInWei" TEXT NOT NULL,
    "estOutWei" TEXT NOT NULL,
    "estPnlWei" TEXT NOT NULL,
    "pnlUsd" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,

    CONSTRAINT "Opportunity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Execution" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "network" TEXT NOT NULL,
    "lender" TEXT NOT NULL,
    "routeJson" TEXT NOT NULL,
    "base" TEXT NOT NULL,
    "repayWei" TEXT NOT NULL,
    "pnlWei" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,

    CONSTRAINT "Execution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Setting" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "minProfitUsd" DOUBLE PRECISION NOT NULL DEFAULT 1.0,

    CONSTRAINT "Setting_pkey" PRIMARY KEY ("id")
);
