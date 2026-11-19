-- Phase 7 — Telegram chat ↔ account bindings. Guarded for db-push baselines.
CREATE TABLE IF NOT EXISTS "TelegramLink" (
    "chatId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramLink_pkey" PRIMARY KEY ("chatId")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TelegramLink_userId_idx" ON "TelegramLink"("userId");

-- AddForeignKey — PostgreSQL has no IF NOT EXISTS for ADD CONSTRAINT
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'TelegramLink_userId_fkey' AND conrelid = '"TelegramLink"'::regclass
  ) THEN
    ALTER TABLE "TelegramLink" ADD CONSTRAINT "TelegramLink_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
