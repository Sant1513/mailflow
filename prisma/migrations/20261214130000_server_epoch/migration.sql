-- The order in which the laptop and the Oracle server have run MailFlow (automatic take-over, see
-- docs/failover-sync-spec.md "Phase 2"). A new table only: nothing existing is changed.
CREATE TABLE "ServerEpoch" (
    "id" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL,
    "node" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServerEpoch_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ServerEpoch_epoch_idx" ON "ServerEpoch"("epoch");

-- Same as every other table: no access through Supabase's public API (the app's own role bypasses this).
ALTER TABLE "ServerEpoch" ENABLE ROW LEVEL SECURITY;
