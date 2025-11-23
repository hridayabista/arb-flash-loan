/*
  Warnings:

  - The primary key for the `Setting` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - A unique constraint covering the columns `[routeHash,blockNumber]` on the table `Opportunity` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[chainId,address]` on the table `Token` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `blockNumber` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `deadline` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `outFinalMinWei` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `outFirstMinWei` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `routeHash` to the `Opportunity` table without a default value. This is not possible if the table is not empty.
  - Added the required column `chainId` to the `Setting` table without a default value. This is not possible if the table is not empty.
  - Added the required column `chainId` to the `TreasuryAction` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "PriceSource" AS ENUM ('CHAINLINK', 'ROUTER_MID', 'MANUAL');

-- CreateEnum
CREATE TYPE "RelayKind" AS ENUM ('PRIVATE', 'PUBLIC');

-- CreateEnum
CREATE TYPE "TokenListKind" AS ENUM ('ALLOW', 'BLOCK');

-- AlterEnum
ALTER TYPE "ExecStatus" ADD VALUE 'SIMULATING';

-- DropForeignKey
ALTER TABLE "Execution" DROP CONSTRAINT "Execution_opportunityId_fkey";

-- DropForeignKey
ALTER TABLE "ExecutionEvent" DROP CONSTRAINT "ExecutionEvent_executionId_fkey";

-- DropIndex
DROP INDEX "Token_address_key";

-- DropIndex
DROP INDEX "TreasuryAction_createdAt_action_idx";

-- AlterTable
ALTER TABLE "BalanceSnapshot" ADD COLUMN     "tokenId" TEXT;

-- AlterTable
ALTER TABLE "Execution" ADD COLUMN     "calldataHash" TEXT,
ADD COLUMN     "errorCode" TEXT,
ADD COLUMN     "errorMeta" JSONB,
ADD COLUMN     "nonce" BIGINT,
ADD COLUMN     "profitAmountWei" BIGINT,
ADD COLUMN     "profitToken" TEXT,
ADD COLUMN     "relayEndpoint" TEXT,
ADD COLUMN     "relayKind" "RelayKind";

-- AlterTable
ALTER TABLE "Opportunity" ADD COLUMN     "blockNumber" INTEGER NOT NULL,
ADD COLUMN     "deadline" BIGINT NOT NULL,
ADD COLUMN     "mempoolGasPctl" INTEGER,
ADD COLUMN     "meta" JSONB,
ADD COLUMN     "oracleDivergenceBps" INTEGER,
ADD COLUMN     "outFinalMinWei" BIGINT NOT NULL,
ADD COLUMN     "outFirstMinWei" BIGINT NOT NULL,
ADD COLUMN     "priceImpactBps" INTEGER,
ADD COLUMN     "routeHash" TEXT NOT NULL,
ADD COLUMN     "sandwichRiskScore" INTEGER;

-- AlterTable
ALTER TABLE "Setting" DROP CONSTRAINT "Setting_pkey",
ADD COLUMN     "chainId" INTEGER NOT NULL,
ADD COLUMN     "circuitConfig" JSONB,
ADD COLUMN     "deadlineSecs" INTEGER NOT NULL DEFAULT 45,
ADD COLUMN     "extras" JSONB,
ADD COLUMN     "quoteTtlMs" INTEGER NOT NULL DEFAULT 1500,
ADD COLUMN     "slippageHighBps" INTEGER NOT NULL DEFAULT 80,
ADD COLUMN     "slippageLowBps" INTEGER NOT NULL DEFAULT 15,
ADD COLUMN     "slippageMaxHighBps" INTEGER NOT NULL DEFAULT 120,
ADD COLUMN     "slippageMaxLowBps" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "slippageMaxMedBps" INTEGER NOT NULL DEFAULT 70,
ADD COLUMN     "slippageMedBps" INTEGER NOT NULL DEFAULT 40,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ADD CONSTRAINT "Setting_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "Token" ADD COLUMN     "minLiquidityUsd" DECIMAL(38,18),
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "paused" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TreasuryAction" ADD COLUMN     "chainId" INTEGER NOT NULL,
ADD COLUMN     "meta" JSONB;

-- CreateTable
CREATE TABLE "Chain" (
    "id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "rpcUrl" TEXT NOT NULL,
    "aavePool" TEXT NOT NULL,
    "balancerVault" TEXT NOT NULL,
    "uniV3Router" TEXT NOT NULL,
    "camelotV2" TEXT NOT NULL,
    "weth" TEXT NOT NULL,
    "usdc" TEXT NOT NULL,
    "flashExecArb" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Chain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TokenTag" (
    "id" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "tag" TEXT NOT NULL,

    CONSTRAINT "TokenTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TokenList" (
    "id" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "kind" "TokenListKind" NOT NULL,
    "reason" TEXT,

    CONSTRAINT "TokenList_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pool" (
    "id" TEXT NOT NULL,
    "chainId" INTEGER NOT NULL,
    "dex" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "token0" TEXT NOT NULL,
    "token1" TEXT NOT NULL,
    "fee" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "liquidityUsd" DECIMAL(38,18),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "meta" JSONB,

    CONSTRAINT "Pool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PoolSnapshot" (
    "id" TEXT NOT NULL,
    "poolId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reserve0Wei" BIGINT,
    "reserve1Wei" BIGINT,
    "liquidityUsd" DECIMAL(38,18),
    "price0in1" DECIMAL(38,18),
    "price1in0" DECIMAL(38,18),
    "meta" JSONB,

    CONSTRAINT "PoolSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceSnapshot" (
    "id" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "priceUsd" DECIMAL(38,18) NOT NULL,
    "source" "PriceSource" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PriceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Wallet" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "label" TEXT,
    "chainId" INTEGER NOT NULL,
    "address" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "meta" JSONB,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Allowance" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "chainId" INTEGER NOT NULL,
    "owner" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "spender" TEXT NOT NULL,
    "allowance" BIGINT NOT NULL,

    CONSTRAINT "Allowance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TokenTag_tag_idx" ON "TokenTag"("tag");

-- CreateIndex
CREATE UNIQUE INDEX "TokenTag_tokenId_tag_key" ON "TokenTag"("tokenId", "tag");

-- CreateIndex
CREATE INDEX "TokenList_kind_idx" ON "TokenList"("kind");

-- CreateIndex
CREATE UNIQUE INDEX "TokenList_tokenId_kind_key" ON "TokenList"("tokenId", "kind");

-- CreateIndex
CREATE INDEX "Pool_chainId_dex_idx" ON "Pool"("chainId", "dex");

-- CreateIndex
CREATE INDEX "Pool_token0_token1_idx" ON "Pool"("token0", "token1");

-- CreateIndex
CREATE UNIQUE INDEX "Pool_chainId_address_key" ON "Pool"("chainId", "address");

-- CreateIndex
CREATE INDEX "PoolSnapshot_poolId_at_idx" ON "PoolSnapshot"("poolId", "at");

-- CreateIndex
CREATE INDEX "PriceSnapshot_tokenId_at_idx" ON "PriceSnapshot"("tokenId", "at");

-- CreateIndex
CREATE INDEX "PriceSnapshot_source_at_idx" ON "PriceSnapshot"("source", "at");

-- CreateIndex
CREATE UNIQUE INDEX "Wallet_address_key" ON "Wallet"("address");

-- CreateIndex
CREATE INDEX "Wallet_chainId_role_idx" ON "Wallet"("chainId", "role");

-- CreateIndex
CREATE INDEX "Allowance_chainId_owner_token_spender_at_idx" ON "Allowance"("chainId", "owner", "token", "spender", "at");

-- CreateIndex
CREATE INDEX "Execution_relayKind_createdAt_idx" ON "Execution"("relayKind", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Opportunity_routeHash_blockNumber_key" ON "Opportunity"("routeHash", "blockNumber");

-- CreateIndex
CREATE INDEX "Setting_chainId_idx" ON "Setting"("chainId");

-- CreateIndex
CREATE UNIQUE INDEX "Token_chainId_address_key" ON "Token"("chainId", "address");

-- CreateIndex
CREATE INDEX "TreasuryAction_chainId_createdAt_action_idx" ON "TreasuryAction"("chainId", "createdAt", "action");

-- AddForeignKey
ALTER TABLE "TokenTag" ADD CONSTRAINT "TokenTag_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "Token"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TokenList" ADD CONSTRAINT "TokenList_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "Token"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PoolSnapshot" ADD CONSTRAINT "PoolSnapshot_poolId_fkey" FOREIGN KEY ("poolId") REFERENCES "Pool"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceSnapshot" ADD CONSTRAINT "PriceSnapshot_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "Token"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Execution" ADD CONSTRAINT "Execution_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionEvent" ADD CONSTRAINT "ExecutionEvent_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "Execution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BalanceSnapshot" ADD CONSTRAINT "BalanceSnapshot_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "Token"("id") ON DELETE SET NULL ON UPDATE CASCADE;
