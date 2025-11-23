/*
  Warnings:

  - A unique constraint covering the columns `[address]` on the table `Token` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "Token_chainId_address_key";

-- AlterTable
ALTER TABLE "Token" ADD COLUMN     "allowedRisksCsvOverride" TEXT,
ADD COLUMN     "autoExecEligible" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "minProfitUsdOverride" DECIMAL(38,18);

-- CreateIndex
CREATE UNIQUE INDEX "Token_address_key" ON "Token"("address");
