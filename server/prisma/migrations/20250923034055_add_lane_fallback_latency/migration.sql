-- AlterTable
ALTER TABLE "Execution" ADD COLUMN     "fallbackReason" TEXT,
ADD COLUMN     "fillLatencyMs" INTEGER;

-- CreateIndex
CREATE INDEX "Execution_fallbackReason_createdAt_idx" ON "Execution"("fallbackReason", "createdAt");
