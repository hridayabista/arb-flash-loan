-- AlterTable
ALTER TABLE "Execution" ADD COLUMN     "gasPrice" TEXT,
ADD COLUMN     "gasUsed" TEXT;

-- AlterTable
ALTER TABLE "Setting" ADD COLUMN     "backrunOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lender" TEXT NOT NULL DEFAULT 'BAL',
ADD COLUMN     "maxConsecFails" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "maxGasGwei" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "maxPendingSecs" INTEGER NOT NULL DEFAULT 45,
ADD COLUMN     "maxSwapSlippageBps" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "minEthBufferWei" TEXT NOT NULL DEFAULT '5000000000000000',
ADD COLUMN     "privateTx" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "rebalanceIntervalSec" INTEGER NOT NULL DEFAULT 3600,
ADD COLUMN     "skimOnWinUsd" DOUBLE PRECISION NOT NULL DEFAULT 20.0,
ADD COLUMN     "targetEthBufferWei" TEXT NOT NULL DEFAULT '15000000000000000',
ALTER COLUMN "minProfitUsd" SET DEFAULT 1.5;

-- CreateTable
CREATE TABLE "TreasuryAction" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "action" TEXT NOT NULL,
    "tokenIn" TEXT,
    "tokenOut" TEXT,
    "amountInWei" TEXT,
    "amountOutWei" TEXT,
    "txHash" TEXT,
    "note" TEXT,

    CONSTRAINT "TreasuryAction_pkey" PRIMARY KEY ("id")
);
