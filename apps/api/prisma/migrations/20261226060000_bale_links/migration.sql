-- Bale (بله) chat ↔ account links (bale.ts), mirroring "TelegramLink".
CREATE TABLE "BaleLink" (
    "chatId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BaleLink_pkey" PRIMARY KEY ("chatId")
);
CREATE INDEX "BaleLink_userId_idx" ON "BaleLink"("userId");
ALTER TABLE "BaleLink" ADD CONSTRAINT "BaleLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
