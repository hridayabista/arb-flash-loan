-- AlterTable
ALTER TABLE "PriceSnapshot" ADD COLUMN     "confidence" DECIMAL(5,4);

-- CreateTable
CREATE TABLE "RiskConfig" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "weights" JSONB NOT NULL,

    CONSTRAINT "RiskConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BreakerState" (
    "chainId" INTEGER NOT NULL,
    "failCount" INTEGER NOT NULL DEFAULT 0,
    "pausedByBreaker" BOOLEAN NOT NULL DEFAULT false,
    "lastAckAt" TIMESTAMP(3),

    CONSTRAINT "BreakerState_pkey" PRIMARY KEY ("chainId")
);

-- CreateTable
CREATE TABLE "GasSample" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lane" TEXT NOT NULL,
    "gasWei" BIGINT NOT NULL,
    "baseFeeWei" BIGINT,

    CONSTRAINT "GasSample_pkey" PRIMARY KEY ("id")
);
