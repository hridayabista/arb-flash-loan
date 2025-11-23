/*
  Warnings:

  - You are about to drop the column `gasPrice` on the `Execution` table. All the data in the column will be lost.
  - You are about to drop the column `network` on the `Execution` table. All the data in the column will be lost.
  - You are about to drop the column `reason` on the `Execution` table. All the data in the column will be lost.
  - The `routeJson` column on the `Execution` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `repayWei` column on the `Execution` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `pnlWei` column on the `Execution` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `status` column on the `Execution` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `gasUsed` column on the `Execution` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - You are about to drop the column `estOutWei` on the `Opportunity` table. All the data in the column will be lost.
  - You are about to drop the column `estPnlWei` on the `Opportunity` table. All the data in the column will be lost.
  - You are about to drop the column `network` on the `Opportunity` table. All the data in the column will be lost.
  - You are about to drop the column `pnlUsd` on the `Opportunity` table. All the data in the column will be lost.
  - You are about to drop the column `riskPct` on the `Opportunity` table. All the data in the column will be lost.
  - The `riskLevel` column on the `Opportunity` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - You are about to alter the column `minProfitUsd` on the `Setting` table. The data in that column could be lost. The data in that column will be cast from `DoublePrecision` to `Decimal(38,18)`.
  - The `lender` column on the `Setting` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - You are about to alter the column `maxGasGwei` on the `Setting` table. The data in that column could be lost. The data in that column will be cast from `DoublePrecision` to `Integer`.
  - The `minEthBufferWei` column on the `Setting` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - You are about to alter the column `skimOnWinUsd` on the `Setting` table. The data in that column could be lost. The data in that column will be cast from `DoublePrecision` to `Decimal(38,18)`.
  - The `targetEthBufferWei` column on the `Setting` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `amountInWei` column on the `TreasuryAction` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - The `amountOutWei` column on the `TreasuryAction` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - A unique constraint covering the columns `[txHash]` on the table `Execution` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `opportunityId` to the `Execution` table without a default value. This is not possible if the table is not empty.
  - Changed the type of `lender` on the `Execution` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.
  - Added the required column `chainId` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `expectedOutWei` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `flashFeeWei` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `gasCostWei` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `l1DataFeeWei` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `lender` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `netProfitUsd` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `netProfitWei` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Changed the type of `amountInWei` on the `Opportunity` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.
  - Added the required column `chainId` to the `Token` table without a default value. This is not possible if the table is not empty.
  - Added the required column `name` to the `Token` table without a default value. This is not possible if the table is not empty.
  - Added the required column `updatedAt` to the `Token` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "RiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "ExecStatus" AS ENUM ('PENDING', 'SENT', 'CONFIRMED', 'REVERTED', 'FAILED', 'DROPPED');

-- CreateEnum
CREATE TYPE "Lender" AS ENUM ('BAL', 'AAVE');

-- AlterTable
ALTER TABLE "Execution" DROP COLUMN "gasPrice",
DROP COLUMN "network",
DROP COLUMN "reason",
ADD COLUMN     "blockNumber" INTEGER,
ADD COLUMN     "finishedAt" TIMESTAMP(3),
ADD COLUMN     "gasPriceWei" BIGINT,
ADD COLUMN     "message" TEXT,
ADD COLUMN     "opportunityId" TEXT NOT NULL,
ADD COLUMN     "pnlUsd" DECIMAL(38,18),
ADD COLUMN     "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
DROP COLUMN "lender",
ADD COLUMN     "lender" "Lender" NOT NULL,
DROP COLUMN "routeJson",
ADD COLUMN     "routeJson" JSONB,
ALTER COLUMN "base" DROP NOT NULL,
DROP COLUMN "repayWei",
ADD COLUMN     "repayWei" BIGINT,
DROP COLUMN "pnlWei",
ADD COLUMN     "pnlWei" BIGINT,
ALTER COLUMN "txHash" DROP NOT NULL,
DROP COLUMN "status",
ADD COLUMN     "status" "ExecStatus" NOT NULL DEFAULT 'PENDING',
DROP COLUMN "gasUsed",
ADD COLUMN     "gasUsed" BIGINT;

-- AlterTable
ALTER TABLE "Opportunity" DROP COLUMN "estOutWei",
DROP COLUMN "estPnlWei",
DROP COLUMN "network",
DROP COLUMN "pnlUsd",
DROP COLUMN "riskPct",
ADD COLUMN     "chainId" INTEGER NOT NULL,
ADD COLUMN     "expectedOutWei" BIGINT NOT NULL,
ADD COLUMN     "flashFeeWei" BIGINT NOT NULL,
ADD COLUMN     "gasCostWei" BIGINT NOT NULL,
ADD COLUMN     "isProfitable" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "l1DataFeeWei" BIGINT NOT NULL,
ADD COLUMN     "lender" "Lender" NOT NULL,
ADD COLUMN     "netProfitUsd" DECIMAL(38,18) NOT NULL,
ADD COLUMN     "netProfitWei" BIGINT NOT NULL,
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "riskScore" INTEGER NOT NULL DEFAULT 50,
DROP COLUMN "amountInWei",
ADD COLUMN     "amountInWei" BIGINT NOT NULL,
DROP COLUMN "riskLevel",
ADD COLUMN     "riskLevel" "RiskLevel" NOT NULL DEFAULT 'MEDIUM';

-- AlterTable
ALTER TABLE "Setting" ADD COLUMN     "allowedRisksCsv" TEXT NOT NULL DEFAULT 'LOW,MEDIUM',
ADD COLUMN     "sweepThresholdUsd" DECIMAL(38,18) NOT NULL DEFAULT 20.0,
ALTER COLUMN "minProfitUsd" SET DEFAULT 2.0,
ALTER COLUMN "minProfitUsd" SET DATA TYPE DECIMAL(38,18),
DROP COLUMN "lender",
ADD COLUMN     "lender" "Lender" NOT NULL DEFAULT 'BAL',
ALTER COLUMN "maxGasGwei" SET DEFAULT 0,
ALTER COLUMN "maxGasGwei" SET DATA TYPE INTEGER,
DROP COLUMN "minEthBufferWei",
ADD COLUMN     "minEthBufferWei" BIGINT NOT NULL DEFAULT 5000000000000000,
ALTER COLUMN "skimOnWinUsd" SET DATA TYPE DECIMAL(38,18),
DROP COLUMN "targetEthBufferWei",
ADD COLUMN     "targetEthBufferWei" BIGINT NOT NULL DEFAULT 15000000000000000;

-- AlterTable
ALTER TABLE "Token" ADD COLUMN     "chainId" INTEGER NOT NULL,
ADD COLUMN     "coingeckoId" VARCHAR(128),
ADD COLUMN     "name" TEXT NOT NULL,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL;

-- AlterTable
ALTER TABLE "TreasuryAction" DROP COLUMN "amountInWei",
ADD COLUMN     "amountInWei" BIGINT,
DROP COLUMN "amountOutWei",
ADD COLUMN     "amountOutWei" BIGINT;

-- CreateTable
CREATE TABLE "ExecutionEvent" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "executionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "progress" INTEGER NOT NULL,
    "message" TEXT NOT NULL,
    "txHash" TEXT,

    CONSTRAINT "ExecutionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BalanceSnapshot" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "chainId" INTEGER NOT NULL,
    "wallet" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "amountWei" BIGINT NOT NULL,
    "usdValue" DECIMAL(38,18) NOT NULL,

    CONSTRAINT "BalanceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExecutionEvent_executionId_at_idx" ON "ExecutionEvent"("executionId", "at");

-- CreateIndex
CREATE INDEX "BalanceSnapshot_wallet_at_idx" ON "BalanceSnapshot"("wallet", "at");

-- CreateIndex
CREATE INDEX "BalanceSnapshot_token_at_idx" ON "BalanceSnapshot"("token", "at");

-- CreateIndex
CREATE INDEX "BalanceSnapshot_chainId_at_idx" ON "BalanceSnapshot"("chainId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "Execution_txHash_key" ON "Execution"("txHash");

-- CreateIndex
CREATE INDEX "Execution_status_createdAt_idx" ON "Execution"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Execution_blockNumber_idx" ON "Execution"("blockNumber");

-- CreateIndex
CREATE INDEX "Opportunity_chainId_lender_riskLevel_isProfitable_createdAt_idx" ON "Opportunity"("chainId", "lender", "riskLevel", "isProfitable", "createdAt");

-- CreateIndex
CREATE INDEX "Opportunity_tokenA_tokenB_feeAB_useV2Second_idx" ON "Opportunity"("tokenA", "tokenB", "feeAB", "useV2Second");

-- CreateIndex
CREATE INDEX "Opportunity_netProfitUsd_idx" ON "Opportunity"("netProfitUsd");

-- CreateIndex
CREATE INDEX "Token_chainId_enabled_idx" ON "Token"("chainId", "enabled");

-- CreateIndex
CREATE INDEX "Token_symbol_idx" ON "Token"("symbol");

-- CreateIndex
CREATE INDEX "TreasuryAction_createdAt_action_idx" ON "TreasuryAction"("createdAt", "action");

-- AddForeignKey
ALTER TABLE "Execution" ADD CONSTRAINT "Execution_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionEvent" ADD CONSTRAINT "ExecutionEvent_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "Execution"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
